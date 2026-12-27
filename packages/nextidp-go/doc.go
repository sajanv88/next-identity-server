// Package nextidp signs people in to Go apps and checks access tokens in Go APIs, against
// Next-Identity Server or any OpenID provider.
//
// This package is the core, on net/http, which chi, http.ServeMux and gorilla/mux use as
// is. fiberidp, grpcidp and mcpidp adapt it to Fiber v3, gRPC and the MCP Go SDK, and
// redisstore keeps sessions in Redis.
package nextidp
