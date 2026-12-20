// Compiled into Termix's private tailscaled. Tailscale resolves the requesting
// node from the authenticated peer connection, never a caller-provided login.
package main

import (
	"net/http"
	"os/user"
	"regexp"

	"tailscale.com/ipn/ipnlocal"
)

func init() {
	ipnlocal.RegisterPeerAPIHandler("/v0/termix-username", serveUsername)
}

var validUsername = regexp.MustCompile("^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,62}[$]?$")

func serveUsername(h ipnlocal.PeerAPIHandler, w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodGet || !h.IsSelfUntagged() || h.Self().User() == 0 || !h.LocalBackend().ShouldRunSSH() {
		http.NotFound(w, r)
		return
	}
	account, err := user.Current()
	if err != nil || !validUsername.MatchString(account.Username) {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("X-Termix-Username", account.Username)
	w.WriteHeader(http.StatusNoContent)
}
