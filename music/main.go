// Command vidharbor-music runs one search or one download. Signed media URLs
// and account credentials stay in this process, never in the task database.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/guohuiyuan/music-lib/kugou"
	"github.com/guohuiyuan/music-lib/kuwo"
	"github.com/guohuiyuan/music-lib/migu"
	"github.com/guohuiyuan/music-lib/model"
	"github.com/guohuiyuan/music-lib/netease"
)

type track struct {
	Source   string            `json:"source"`
	ID       string            `json:"id"`
	Name     string            `json:"name"`
	Artist   string            `json:"artist"`
	Album    string            `json:"album"`
	Duration int               `json:"duration"`
	Lossless string            `json:"lossless"`
	Extra    map[string]string `json:"extra,omitempty"`
}

type provider interface {
	Search(string) ([]model.Song, error)
	GetDownloadURLWithQuality(*model.Song, string) (string, error)
}

func client(source string, download bool) (provider, error) {
	switch source {
	case "kuwo":
		return kuwo.New(""), nil
	case "migu":
		return migu.New(""), nil
	}
	if source != "kugou" && source != "netease" {
		return nil, errors.New("unknown music provider")
	}
	var cookie string
	if download {
		if path := os.Getenv("VIDHARBOR_" + strings.ToUpper(source) + "_COOKIE_FILE"); path != "" {
			data, err := os.ReadFile(path)
			if err != nil {
				return nil, errCookie
			}
			cookie = strings.TrimSpace(string(data))
			if cookie == "" || strings.ContainsAny(cookie, "\r\n") {
				return nil, errCookie
			}
		}
	}
	if source == "kugou" {
		return kugou.New(cookie), nil
	}
	return netease.New(cookie), nil
}

// Some music-lib endpoints still use HTTP. Enforce TLS before the first
// request, including redirects, and keep requests on the selected provider.
type providerTransport struct {
	source    string
	transport http.RoundTripper
	probe     context.Context
}

func (t providerTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	host := strings.ToLower(r.URL.Hostname())
	allowed := false
	switch t.source {
	case "kugou":
		allowed = strings.HasSuffix(host, ".kugou.com")
	case "kuwo":
		allowed = strings.HasSuffix(host, ".kuwo.cn")
	case "migu":
		allowed = strings.HasSuffix(host, ".migu.cn")
	case "netease":
		allowed = host == "music.163.com" || strings.HasSuffix(host, ".music.163.com") || strings.HasSuffix(host, ".music.126.net")
	}
	if !allowed || r.URL.User != nil || r.URL.Port() != "" || (r.URL.Scheme != "https" && r.URL.Scheme != "http") {
		return nil, errors.New("untrusted music host")
	}
	ctx := r.Context()
	if t.probe != nil {
		ctx = t.probe
	}
	req := r.Clone(ctx)
	req.URL.Scheme = "https"
	// Do not forward synthetic client addresses inserted by music-lib.
	req.Header.Del("X-Forwarded-For")
	req.Header.Del("X-Real-IP")
	return t.transport.RoundTrip(req)
}

func search(p provider, source, query string, transport providerTransport) error {
	songs, err := p.Search(query)
	if err != nil {
		return err
	}
	items := searchTracks(songs, source)
	// Search stays anonymous. Use the download account only to resolve audio URLs.
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	transport.probe = ctx
	http.DefaultTransport = transport
	// Give each worker its own provider client. Return unchecked tracks on timeout.
	jobs := make(chan *track, len(items))
	for i := range items {
		jobs <- &items[i]
	}
	close(jobs)
	var workers sync.WaitGroup
	for range min(2, len(items)) {
		account, err := client(source, true)
		if err != nil {
			break
		}
		workers.Go(func() {
			for item := range jobs {
				if ctx.Err() != nil {
					return
				}
				item.Lossless = checkLossless(ctx, account, *item)
			}
		})
	}
	workers.Wait()
	return json.NewEncoder(os.Stdout).Encode(items)
}

func searchTracks(songs []model.Song, source string) []track {
	results := make([]track, 0, len(songs))
	for _, song := range songs {
		item := track{Lossless: "unknown", Source: source, ID: song.ID, Name: song.Name, Artist: song.Artist, Album: song.Album, Duration: song.Duration}
		if source == "migu" {
			// music-lib 的复合 ID 包含竖线。用内容 ID 归档，保留解析所需的原始字段。
			item.ID = song.Extra["content_id"]
			// 咪咕的部分 3D 版本没有时长，无法核对完整性。
			if song.Duration == 0 {
				continue
			}
			item.Extra = make(map[string]string)
			for _, key := range []string{"content_id", "resource_type", "format_type", "copyright_id", "song_id", "album_id"} {
				if value, ok := song.Extra[key]; ok {
					item.Extra[key] = value
				}
			}
		}
		if source == "kugou" {
			item.Extra = make(map[string]string)
			for _, key := range []string{"hash", "sq_hash", "res_hash", "album_audio_id", "album_id", "privilege"} {
				item.Extra[key] = song.Extra[key]
			}
		}
		results = append(results, item)
	}
	return results
}

var (
	errUnavailable = errors.New("lossless unavailable")
	errMedia       = errors.New("audio request failed")
	errFormat      = errors.New("expected native FLAC")
	errCookie      = errors.New("cannot load music credentials")
)

func checkLossless(ctx context.Context, p provider, item track) string {
	_, err := losslessURL(p, item)
	if ctx.Err() != nil || err == errMedia {
		return "unknown"
	}
	if err != nil {
		return "unavailable"
	}
	return "available"
}

func losslessURL(p provider, item track) (string, error) {
	song := &model.Song{Source: item.Source, ID: item.ID, Name: item.Name, Artist: item.Artist, Album: item.Album, Duration: item.Duration, Extra: item.Extra}
	failure := errUnavailable
	for _, q := range []string{"hires", "lossless"} {
		url, err := p.GetDownloadURLWithQuality(song, q)
		if err == nil && url != "" {
			return url, nil
		}
		var network net.Error
		if errors.As(err, &network) {
			failure = errMedia
		}
	}
	return "", failure
}

func download(p provider, item track) error {
	url, err := losslessURL(p, item)
	if err != nil {
		return err
	}
	res, err := (&http.Client{Timeout: 4 * time.Minute}).Get(url)
	if err != nil {
		return errMedia
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return errMedia
	}
	var signature [4]byte
	if _, err = io.ReadFull(res.Body, signature[:]); err != nil {
		return errMedia
	}
	if string(signature[:]) != "fLaC" {
		return errFormat
	}
	f, err := os.OpenFile("source.flac", os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	if _, err = f.Write(signature[:]); err == nil {
		_, err = io.Copy(f, res.Body)
	}
	closeErr := f.Close()
	if err != nil {
		var local *os.PathError
		if !errors.As(err, &local) {
			return errMedia
		}
		return err
	}
	return closeErr
}

func run(args []string) error {
	if len(args) != 3 {
		return errors.New("invalid command")
	}
	action, source, input := args[0], args[1], args[2]
	p, err := client(source, action == "download")
	if err != nil {
		return err
	}
	original := http.DefaultTransport
	transport := providerTransport{source: source, transport: original}
	http.DefaultTransport = transport
	defer func() { http.DefaultTransport = original }()
	switch action {
	case "search":
		return search(p, source, input, transport)
	case "download":
		var item track
		if json.Unmarshal([]byte(input), &item) != nil || item.Source != source || item.ID == "" {
			return errors.New("invalid track")
		}
		return download(p, item)
	}
	return errors.New("invalid command")
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		// Upstream errors can contain credentials or signed URLs.
		fmt.Fprintln(os.Stderr, "music operation failed")
		switch err {
		case errUnavailable:
			os.Exit(10)
		case errMedia:
			os.Exit(11)
		case errFormat:
			os.Exit(12)
		case errCookie:
			os.Exit(13)
		}
		os.Exit(1)
	}
}
