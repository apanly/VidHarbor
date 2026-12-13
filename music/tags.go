package main

import (
	"bytes"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
)

// Only public provider artwork can travel in a signed selection. All requests,
// including redirects, still pass through providerTransport.
func publicCover(raw, source string) string {
	u, err := url.Parse(raw)
	if err != nil || u.RawQuery != "" || u.Fragment != "" || u.User != nil || u.Port() != "" ||
		(u.Scheme != "http" && u.Scheme != "https") || !providerHost(source, strings.ToLower(u.Hostname())) {
		return ""
	}
	u.Scheme = "https"
	return u.String()
}

type tags struct {
	Lyrics string `json:"lyrics"`
	Cover  string `json:"cover"`
}

// Upstream artwork and lyrics are optional. A local write error is fatal.
func readTags(p provider, item track) (tags, error) {
	var result tags
	if lyrics, err := p.GetLyrics(item.song()); err == nil && len(lyrics) <= 64<<10 && !strings.ContainsRune(lyrics, 0) {
		result.Lyrics = strings.TrimSpace(lyrics)
	}
	if item.Cover == "" {
		return result, nil
	}
	resp, err := http.Get(item.Cover)
	if err != nil {
		return result, nil
	}
	defer resp.Body.Close()
	const limit = 8 << 20
	if resp.StatusCode != http.StatusOK || resp.ContentLength > limit {
		return result, nil
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(data) > limit {
		return result, nil
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width > 4096 || cfg.Height > 4096 || (format != "jpeg" && format != "png") {
		return result, nil
	}
	if _, _, err := image.Decode(bytes.NewReader(data)); err != nil {
		return result, nil
	}
	file, err := os.OpenFile(".cover."+format, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return result, err
	}
	_, err = file.Write(data)
	closeErr := file.Close()
	if err != nil {
		return result, err
	}
	result.Cover = format
	return result, closeErr
}
