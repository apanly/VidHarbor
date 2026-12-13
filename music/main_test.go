package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"

	"github.com/guohuiyuan/music-lib/model"
)

type transportFunc func(*http.Request) (*http.Response, error)

func (f transportFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestProviderTransport(t *testing.T) {
	sent := 0
	tr := providerTransport{source: "kugou", transport: transportFunc(func(r *http.Request) (*http.Response, error) {
		sent++
		if r.Header.Get("X-Forwarded-For") != "" || r.Header.Get("X-Real-IP") != "" {
			t.Fatal("synthetic address headers were forwarded")
		}
		if r.URL.Scheme != "https" || r.URL.Host != "songsearch.kugou.com" {
			t.Fatalf("unexpected destination: %s", r.URL)
		}
		return &http.Response{StatusCode: 200}, nil
	})}
	for _, host := range []string{"songsearch.kugou.com", "kugou.com.example.org", "foo.kugou.com:1234", "localhost", "a.qq.com", "user@a.kugou.com"} {
		r, err := http.NewRequest("GET", "http://"+host, nil)
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("X-Forwarded-For", "192.0.2.1")
		r.Header.Set("X-Real-IP", "192.0.2.1")
		_, err = tr.RoundTrip(r)
		if (err == nil) != (host == "songsearch.kugou.com") {
			t.Fatalf("wrong decision for %s", host)
		}
	}
	if sent != 1 {
		t.Fatal(sent)
	}
}

type fakeProvider struct {
	qualities []string
	available string
}

func (p *fakeProvider) GetLyrics(*model.Song) (string, error) { return "", nil }
func (p *fakeProvider) Search(string) ([]model.Song, error)   { panic("unexpected search") }
func (p *fakeProvider) GetDownloadURLWithQuality(s *model.Song, q string) (string, error) {
	p.qualities = append(p.qualities, q)
	if p.available == "timeout" {
		return "", context.DeadlineExceeded
	}
	if q == p.available {
		return "https://audio.kugou.com/file", nil
	}
	return "", errors.New("unavailable")
}

func TestLosslessTier(t *testing.T) {
	old := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = old })
	http.DefaultTransport = transportFunc(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Cookie") != "" {
			t.Fatal("credential leaked to media request")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("fLaCfixture"))}, nil
	})
	for _, tc := range []struct {
		source, available string
		want              []string
		success           bool
	}{
		{"kugou", "hires", []string{"hires"}, true},
		{"netease", "lossless", []string{"hires", "lossless"}, true},
		{"kugou", "high", []string{"hires", "lossless"}, false},
	} {
		t.Run(tc.source+tc.available, func(t *testing.T) {
			t.Chdir(t.TempDir())
			p := &fakeProvider{available: tc.available}
			err := download(p, track{Source: tc.source}, "lossless")
			if (err == nil) != tc.success || !slices.Equal(tc.want, p.qualities) {
				t.Fatalf("qualities=%v err=%v", p.qualities, err)
			}
			data, err := os.ReadFile(".source.flac")
			if tc.success && string(data) != "fLaCfixture" || !tc.success && !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("file=%q err=%v", data, err)
			}
		})
	}
}

func TestInvalidInputs(t *testing.T) {
	for _, args := range [][]string{
		{"search", "other", "song"},
		{"download", "kugou", "{}", "high"},
		{"download", "kugou", `{"source":"netease","id":"123"}`, "standard"},
		{"download", "kugou", `{"source":"kugou","id":"123"}`, "other"},
		{"bad", "kugou", "song"},
	} {
		if err := run(args); err == nil {
			t.Fatal(args)
		}
	}
}

func TestRejectMislabeledAudio(t *testing.T) {
	t.Chdir(t.TempDir())
	old := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = old })
	http.DefaultTransport = transportFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("ID3-not-flac"))}, nil
	})
	if err := download(&fakeProvider{available: "lossless"}, track{Source: "kugou"}, "lossless"); err == nil {
		t.Fatal("accepted MP3")
	}
	if _, err := os.Stat(".source.flac"); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("saved invalid audio")
	}
}

func TestRemovedProvider(t *testing.T) {
	t.Setenv("VIDHARBOR_QQ_COOKIE_FILE", "missing-file")
	for _, download := range []bool{false, true} {
		if _, err := client("qq", download); err == nil || err.Error() != "unknown music provider" {
			t.Fatalf("expected unsupported source before reading credentials, got %v", err)
		}
	}
}

func TestAnonymousSources(t *testing.T) {
	for source, host := range map[string]string{"kuwo": "www.kuwo.cn", "migu": "music.migu.cn"} {
		t.Setenv("VIDHARBOR_"+strings.ToUpper(source)+"_COOKIE_FILE", "missing-file")
		if _, err := client(source, true); err != nil {
			t.Fatal(err)
		}
		tr := providerTransport{source: source, transport: transportFunc(func(r *http.Request) (*http.Response, error) {
			if r.URL.Scheme != "https" || r.URL.Host != host {
				t.Fatal(r.URL)
			}
			return &http.Response{StatusCode: 200}, nil
		})}
		for _, target := range []string{"www.kuwo.cn", "music.migu.cn", host + ".example.org"} {
			r, _ := http.NewRequest("GET", "http://"+target, nil)
			if _, err := tr.RoundTrip(r); (err == nil) != (host == target) {
				t.Fatal(target)
			}
		}
	}
}

func TestMiguSearchTracks(t *testing.T) {
	tracks := searchTracks([]model.Song{
		{Name: "十年(国)（3D Audio）", Duration: 0},
		{Name: "十年", Duration: 205, ID: "123|2|SQ", Extra: map[string]string{"content_id": "123", "format_type": "SQ", "resource_type": "2", "unknown": "omit"}},
	}, "migu")
	if len(tracks) != 1 || tracks[0].ID != "123" || len(tracks[0].Extra) != 3 || tracks[0].Extra["format_type"] != "SQ" {
		t.Fatalf("%+v", tracks)
	}
}

func TestSearchLossless(t *testing.T) {
	for _, tc := range []struct{ quality, want string }{
		{"hires", "available"}, {"lossless", "available"}, {"high", "unavailable"}, {"timeout", "unknown"},
	} {
		items := searchTracks([]model.Song{{ID: "1"}}, "kugou")
		items[0].Lossless = checkLossless(t.Context(), &fakeProvider{available: tc.quality}, items[0])
		data, err := json.Marshal(items)
		if err != nil || strings.Contains(string(data), "https://") || items[0].Lossless != tc.want {
			t.Fatalf("search result %s, %v", data, err)
		}
	}
	items := searchTracks([]model.Song{{ID: "1"}}, "kugou")
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	items[0].Lossless = checkLossless(ctx, &fakeProvider{available: "hires"}, items[0])
	if items[0].Lossless != "unknown" {
		t.Fatal(items)
	}
}
