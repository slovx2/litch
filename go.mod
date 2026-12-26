module github.com/slovx2/litch

go 1.26.10

require (
	github.com/Microsoft/go-winio v0.6.2
	github.com/UserExistsError/conpty v0.1.4
	github.com/creack/pty v1.1.24
	github.com/pelletier/go-toml/v2 v2.4.3
	github.com/pkg/sftp v1.13.11
	go.uber.org/zap v1.24.0
	golang.org/x/crypto v0.55.0
	rsc.io/qr v0.2.0
)

require (
	github.com/davecgh/go-spew v1.1.1 // indirect
	github.com/pmezard/go-difflib v1.0.0 // indirect
	gopkg.in/yaml.v3 v3.0.1 // indirect
)

require (
	github.com/gorilla/websocket v1.5.3
	github.com/kr/fs v0.1.0 // indirect
	github.com/slovx2/litch-automation v0.1.0
	github.com/stretchr/testify v1.11.1
	go.uber.org/atomic v1.7.0 // indirect
	go.uber.org/multierr v1.6.0 // indirect
	golang.org/x/sys v0.47.0
)

replace github.com/slovx2/litch-automation => ./third_party/litch-automation
