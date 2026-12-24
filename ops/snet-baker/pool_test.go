package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func localPool(t *testing.T, h http.HandlerFunc) (string, *counters) {
	t.Helper()
	origin := httptest.NewTLSServer(h)
	t.Cleanup(origin.Close)
	c := new(counters)
	tr := upstream(c)
	tr.TLSClientConfig = &tls.Config{RootCAs: origin.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs}
	t.Cleanup(tr.CloseIdleConnections)
	p := httptest.NewServer(handler(origin.Listener.Addr().String(), tr, c))
	t.Cleanup(p.Close)
	return p.URL, c
}

func TestFreshCallsReuseTLS(t *testing.T) {
	var calls atomic.Int32
	uri := "/chains/main/blocks/head/header/shell?x=1&x=2&arg=%2F"
	addr, c := localPool(t, func(w http.ResponseWriter, r *http.Request) {
		if r.RequestURI != uri || r.Close || r.Header.Get("X-Forwarded-For") != "" || r.Header.Get("Accept") != "application/octet-stream" || r.Header.Get("Accept-Encoding") != "" {
			t.Error("unexpected upstream request")
		}
		json.NewEncoder(w).Encode(calls.Add(1))
	})
	for i := 1; i <= 5; i++ {
		req, _ := http.NewRequest("GET", addr+uri, nil)
		req.Close = true
		req.Header.Set("Accept", "application/octet-stream")
		req.Header.Set("Accept-Encoding", "")
		req.Header.Set("X-Forwarded-For", "untrusted")
		cl := http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{DisableCompression: true}}
		resp, err := cl.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		var n int
		if json.Unmarshal(body, &n) != nil || n != i {
			t.Fatal("stale or missing response", string(body))
		}
	}
	if c.dials.Load() != 1 || c.calls.Load() != 5 || c.sent.Load() == 0 {
		t.Fatalf("connections=%d requests=%d", c.dials.Load(), c.calls.Load())
	}
}

func TestBinaryPostNoReplay(t *testing.T) {
	var calls atomic.Int32
	payload := "\x00\x01\xff\x00body"
	addr, _ := localPool(t, func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		b, err := io.ReadAll(r.Body)
		if err != nil || string(b) != payload || r.Method != "POST" || r.Header.Get("Content-Type") != "application/octet-stream" || r.RequestURI != "/injection/operation?async" {
			t.Error("request changed")
		}
		w.WriteHeader(503)
		w.Write(b)
	})
	res, err := http.Post(addr+"/injection/operation?async", "application/octet-stream", strings.NewReader(payload))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	if res.StatusCode != 503 || string(b) != payload || calls.Load() != 1 {
		t.Fatal("status/body altered or replayed")
	}
}

func TestStreamsFlushAndCancel(t *testing.T) {
	finished := make(chan struct{})
	addr, _ := localPool(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/next" {
			w.Write([]byte("ok"))
			return
		}
		w.Write([]byte("head"))
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
			close(finished)
		case <-time.After(5 * time.Second):
		}
	})
	cl := &http.Client{Timeout: 3 * time.Second}
	stream, err := cl.Get(addr + "/monitor/heads/main")
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Body.Close()
	buf := make([]byte, 4)
	if _, err := io.ReadFull(stream.Body, buf); err != nil || string(buf) != "head" {
		t.Fatal("buffered stream", err)
	}
	res, err := cl.Get(addr + "/next")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	stream.Body.Close()
	select {
	case <-finished:
	case <-time.After(2 * time.Second):
		t.Fatal("orphaned upstream stream")
	}
}

func TestNoForwardProxyOrTLSBypass(t *testing.T) {
	c := new(counters)
	p := handler(rpcHost, upstream(c), c)
	for _, req := range []*http.Request{
		httptest.NewRequest("GET", "http://other.invalid/path", nil),
		httptest.NewRequest("CONNECT", "other.invalid:1234", nil),
	} {
		w := httptest.NewRecorder()
		p.ServeHTTP(w, req)
		if w.Code != 400 || c.calls.Load() != 0 {
			t.Fatal("unexpected outbound request")
		}
	}
	origin := httptest.NewTLSServer(http.NotFoundHandler())
	defer origin.Close()
	rec := httptest.NewRecorder()
	h := handler(origin.Listener.Addr().String(), upstream(c), c)
	h.ServeHTTP(rec, httptest.NewRequestWithContext(context.Background(), "GET", "/version", nil))
	if rec.Code != 502 || c.failures.Load() != 1 {
		t.Fatal("untrusted TLS origin accepted")
	}
}
