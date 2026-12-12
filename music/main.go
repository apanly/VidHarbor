// Command vidharbor-music runs one search or one download. Signed media URLs
// and account credentials stay in this process, never in the task database.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/guohuiyuan/music-lib/kugou"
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
	Extra    map[string]string `json:"extra,omitempty"`
}

type provider interface {
	Search(string) ([]model.Song, error)
	GetDownloadURLWithQuality(*model.Song, string) (string, error)
}

func client(source string, download bool) (provider, error) {
	if source != "kugou" && source != "netease" {
		return nil, errors.New("unknown music provider")
	}
	var cookie string
	if download {
		if path := os.Getenv("VIDHARBOR_" + strings.ToUpper(source) + "_COOKIE_FILE"); path != "" {
			data, err := os.ReadFile(path)
			if err != nil {
				return nil, err
			}
			cookie = strings.TrimSpace(string(data))
			if cookie == "" || strings.ContainsAny(cookie, "\r\n") {
				return nil, errors.New("invalid cookie file")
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
}

func (t providerTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	host := strings.ToLower(r.URL.Hostname())
	allowed := false
	switch t.source {
	case "kugou":
		allowed = strings.HasSuffix(host, ".kugou.com")
	case "netease":
		allowed = host == "music.163.com" || strings.HasSuffix(host, ".music.163.com") || strings.HasSuffix(host, ".music.126.net")
	}
	if !allowed || r.URL.User != nil || r.URL.Port() != "" || (r.URL.Scheme != "https" && r.URL.Scheme != "http") {
		return nil, errors.New("untrusted music host")
	}
	req := r.Clone(r.Context())
	req.URL.Scheme = "https"
	// Do not forward synthetic client addresses inserted by music-lib.
	req.Header.Del("X-Forwarded-For")
	req.Header.Del("X-Real-IP")
	return t.transport.RoundTrip(req)
}

func search(p provider, source, query string) error {
	songs, err := p.Search(query)
	if err != nil {
		return err
	}
	results := make([]track, 0, len(songs))
	for _, song := range songs {
		item := track{Source: source, ID: song.ID, Name: song.Name, Artist: song.Artist, Album: song.Album, Duration: song.Duration}
		if source == "kugou" {
			item.Extra = make(map[string]string)
			for _, key := range []string{"hash", "sq_hash", "res_hash", "album_audio_id", "album_id", "privilege"} {
				item.Extra[key] = song.Extra[key]
			}
		}
		results = append(results, item)
	}
	return json.NewEncoder(os.Stdout).Encode(results)
}

func download(p provider, item track) error {
	song := &model.Song{Source: item.Source, ID: item.ID, Name: item.Name, Artist: item.Artist, Album: item.Album, Duration: item.Duration, Extra: item.Extra}
	var url string
	var err error
	for _, q := range []string{"hires", "lossless"} {
		url, err = p.GetDownloadURLWithQuality(song, q)
		if err == nil && url != "" {
			break
		}
	}
	if err != nil || url == "" {
		return errors.New("lossless unavailable")
	}
	res, err := (&http.Client{Timeout: 4 * time.Minute}).Get(url)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return errors.New("audio request failed")
	}
	var signature [4]byte
	if _, err = io.ReadFull(res.Body, signature[:]); err != nil || string(signature[:]) != "fLaC" {
		return errors.New("expected native FLAC")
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
	http.DefaultTransport = providerTransport{source, original}
	defer func() { http.DefaultTransport = original }()
	switch action {
	case "search":
		return search(p, source, input)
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
		os.Exit(1)
	}
}
