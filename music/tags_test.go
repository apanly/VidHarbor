package main

import (
	"bytes"
	"image"
	"image/png"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/guohuiyuan/music-lib/model"
)

type lyricProvider struct{ fakeProvider }

func (*lyricProvider) GetLyrics(*model.Song) (string, error) {
	return "[00:01.23]测试歌词", nil
}

func TestRecordingTags(t *testing.T) {
	t.Chdir(t.TempDir())
	old := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = old })
	var data bytes.Buffer
	if err := png.Encode(&data, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	original := bytes.Clone(data.Bytes())
	http.DefaultTransport = providerTransport{source: "kuwo", transport: transportFunc(func(req *http.Request) (*http.Response, error) {
		if req.URL.Scheme != "https" || req.URL.Host != "img3.kuwo.cn" {
			t.Fatal(req.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(&data)}, nil
	})}
	song := searchTracks([]model.Song{{Cover: "http://img3.kuwo.cn/song.png"}}, "kuwo")[0]
	info, err := readTags(&lyricProvider{}, song)
	if err != nil || info.Cover != "png" || info.Lyrics != "[00:01.23]测试歌词" {
		t.Fatalf("%+v %v", info, err)
	}
	got, err := os.ReadFile(".cover.png")
	if err != nil || !bytes.Equal(got, original) {
		t.Fatal("cover changed", err)
	}
	data.Write(original)
	if _, err := readTags(&lyricProvider{}, song); !os.IsExist(err) {
		t.Fatal("must not overwrite existing artwork", err)
	}
	data.WriteString("not an image")
	info, err = readTags(&fakeProvider{}, song)
	if err != nil || info != (tags{}) {
		t.Fatal(info, err)
	}
	for _, raw := range []string{"https://other.example/cover", "https://img3.kuwo.cn/a?token=x", "https://user@img3.kuwo.cn/a", "file:///tmp/cover.jpg"} {
		if publicCover(raw, "kuwo") != "" {
			t.Fatal(raw)
		}
	}
}

func TestMp3Tiers(t *testing.T) {
	old := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = old })
	for _, tc := range []struct {
		tier, body string
		valid      bool
	}{
		{"high", "ID3\x04sample", true},
		{"standard", "\xff\xfb\x90\x00sample", true},
		{"high", "fLaCsample", false},
		{"standard", "OggSsample", false},
		{"standard", "<html>", false},
	} {
		t.Run(tc.tier, func(t *testing.T) {
			t.Chdir(t.TempDir())
			http.DefaultTransport = transportFunc(func(*http.Request) (*http.Response, error) {
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})
			p := &fakeProvider{available: tc.tier}
			err := download(p, track{Source: "kugou"}, tc.tier)
			if len(p.qualities) != 1 || p.qualities[0] != tc.tier || (err == nil) != tc.valid {
				t.Fatal(p.qualities, err)
			}
			got, err := os.ReadFile(".source.mp3")
			if tc.valid && string(got) != tc.body || !tc.valid && !os.IsNotExist(err) {
				t.Fatal(got, err)
			}
		})
	}
}
