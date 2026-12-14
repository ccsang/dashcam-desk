package main

import "testing"

func TestLocalizedAppName(t *testing.T) {
	if got := localizedAppName("zh-CN", true); got != "证据台" {
		t.Fatalf("localizedAppName(zh-CN, true) = %q, want 证据台", got)
	}
	if got := localizedAppName("zh-CN", false); got != "证据台试用版" {
		t.Fatalf("localizedAppName(zh-CN, false) = %q, want 证据台试用版", got)
	}
	if got := localizedAppName("en-US", true); got != "Dashcam Desk" {
		t.Fatalf("localizedAppName(en-US, true) = %q, want Dashcam Desk", got)
	}
	if got := localizedAppName("en-US", false); got != "Dashcam Desk Preview" {
		t.Fatalf("localizedAppName(en-US, false) = %q, want Dashcam Desk Preview", got)
	}
}
