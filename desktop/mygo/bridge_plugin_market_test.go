package main

import (
	"encoding/json"
	"net/http"
	"testing"
)

func TestParsePluginMarketRoute(t *testing.T) {
	valid := []struct {
		path   string
		method string
		clean  string
		query  string
	}{
		{"", http.MethodGet, "", ""},
		{"/install", http.MethodPost, "/install", ""},
		{"/order", http.MethodPut, "/order", ""},
		{"/default", http.MethodPut, "/default", ""},
		{"/catalog", http.MethodGet, "/catalog", ""},
		{"/catalog?q=amap&point=geo.provider%401", http.MethodGet, "/catalog", "?point=geo.provider%401&q=amap"},
		{"/catalog/refresh", http.MethodPost, "/catalog/refresh", ""},
		{"/catalog/preview", http.MethodPost, "/catalog/preview", ""},
		{"/catalog/install", http.MethodPost, "/catalog/install", ""},
		{"/sources", http.MethodGet, "/sources", ""},
		{"/sources", http.MethodPost, "/sources", ""},
		{"/sources/acme-test", http.MethodPut, "/sources/acme-test", ""},
		{"/sources/acme-test", http.MethodDelete, "/sources/acme-test", ""},
		{"/builtin.geo.amap/state", http.MethodPut, "/builtin.geo.amap/state", ""},
		{"/builtin.geo.amap/test", http.MethodPost, "/builtin.geo.amap/test", ""},
		{"/local.source.cam/rollback", http.MethodPost, "/local.source.cam/rollback", ""},
	}
	for _, tc := range valid {
		clean, query, ok := parsePluginMarketRoute(tc.path, tc.method)
		if !ok || clean != tc.clean || query != tc.query {
			t.Fatalf("expected valid route (%s %s) => (%q, %q, true), got (%q, %q, %v)",
				tc.method, tc.path, tc.clean, tc.query, clean, query, ok)
		}
	}

	invalid := []struct {
		path   string
		method string
	}{
		{"/catalog?unknown=1", http.MethodGet},
		{"/catalog?q=1", http.MethodPost},
		{"/sources/../etc", http.MethodPut},
		{"/builtin.geo.amap/rollback", http.MethodDelete},
		{"/unknown/endpoint", http.MethodGet},
	}
	for _, tc := range invalid {
		if _, _, ok := parsePluginMarketRoute(tc.path, tc.method); ok {
			t.Fatalf("expected invalid route (%s %s) to be rejected", tc.method, tc.path)
		}
	}
}

func TestReencodePluginMarketBodyStrict(t *testing.T) {
	// D6-INV-4: Go struct decoding rejects case-divergent or unknown keys before forwarding to Node
	if _, _, _, err := reencodePluginMarketBody("/install", http.MethodPost, json.RawMessage(`{"Path":"/tmp/a.zip"}`)); err == nil {
		t.Fatal("expected case-divergent Path key to be rejected")
	}
	if _, _, _, err := reencodePluginMarketBody("/install", http.MethodPost, json.RawMessage(`{"path":"/tmp/a.zip","extra":1}`)); err == nil {
		t.Fatal("expected unknown field to be rejected")
	}
	encoded, path, hash, err := reencodePluginMarketBody("/install", http.MethodPost, json.RawMessage(`{"path":"/tmp/a.zip","contentHash":"abc"}`))
	if err != nil || path != "/tmp/a.zip" || hash != "abc" || len(encoded) == 0 {
		t.Fatalf("unexpected reencode result: err=%v path=%q hash=%q body=%s", err, path, hash, encoded)
	}
}

func TestValidateExternalHTTPSURL(t *testing.T) {
	valid := []string{
		"https://plugins.xxstudio.xyz/apply?plugin=xxstudio.sz-suishoupai",
		"https://vendor.example.com/license/buy?sku=pro#step1",
	}
	for _, raw := range valid {
		clean, err := validateExternalHTTPSURL(raw)
		if err != nil || clean != raw {
			t.Fatalf("expected valid https url %q, got clean=%q err=%v", raw, clean, err)
		}
	}

	invalid := []string{
		"",
		"http://plugins.xxstudio.xyz/apply",
		"javascript:alert(1)",
		"file:///etc/passwd",
		"https://user:pass@plugins.xxstudio.xyz/apply",
		"https://plugins.xxstudio.xyz/apply\r\nX-Injected: 1",
		"https:///missing-host",
	}
	for _, raw := range invalid {
		if _, err := validateExternalHTTPSURL(raw); err == nil {
			t.Fatalf("expected invalid external url %q to be rejected", raw)
		}
	}
}
