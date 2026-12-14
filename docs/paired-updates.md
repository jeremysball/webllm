# Tabrun paired diagnostics and updates

The managed laptop uses only the hosted browser app. The agent and
receiver run on a different machine on the same private network.
No install, browser flags, certificate exceptions or inbound ports
on the laptop. Respect browser and network policy. If local network
access is unavailable, disconnect and use the ordinary update button.

## Host

Use Node 24 or later from this checkout. Generate independent random
secrets outside the web root with private permissions. Use 32 random
bytes for WEBLLM_BENCH_TOKEN and 16 random bytes encoded as 32 hex
digits for TABRUN_LAN_KEY. Pass values via private environment files.
Never log either secret or send the benchmark token to the laptop.

- Run node tools/benchmark-loop/agent.mjs serve with WEBLLM_BENCH_TOKEN.
  This is the existing loopback-only benchmark collector on port 8797.
- Set TABRUN_LAN_IP to the host's private IPv4 address and
  TABRUN_RELEASE_FILE to a private absolute path for the latest
  announced digest. Run node tools/benchmark-loop/lan.mjs serve with
  those values and both keys. Bind only the named LAN interface on
  port 8798. No router port forwarding. Stop the process when done.
- On the laptop, open the updated PWA. In Settings → Developer, choose
  LAN diagnostics only. Enter
  http:// followed by the LAN address and :8798 without a trailing
  slash. Enter the LAN key privately and connect. Wait for the
  receiver acknowledgement. Stop to disconnect. Pair again after a
  reload. Credentials stay in memory.
- To report Chat, model preparation and locally started benchmarks,
  check **Share runtime diagnostics for this pairing** before connecting.
  This also shares fixed error and app warning categories, logical CPU
  count, and approximate memory when the browser exposes it. No raw
  console text, prompts, answers, URLs, paths or credentials are sent.
  Requested backend and observed device placement are separate. Missing
  placement is unknown; a mismatch alone does not prove a fallback.
  GPU and NPU utilization are unknown. Developer shows whether the
  receiver acknowledged each event; delivery may fail without affecting Chat.
- Read events with `node tools/benchmark-loop/agent.mjs logs` on the
  host. Only 256 events are retained in memory. LAN cannot start a
  benchmark or run commands. Benchmarks can only be started locally in
  the PWA or through the separate loopback collector.
- Upgrade the collector and LAN receiver together before publishing
  the PWA. Check legacy pairing and a test event, then publish reviewed
  app changes via the normal Pages workflow. Once
  the new build is live, run node tools/benchmark-loop/lan.mjs notify
  with the same release file. The tool verifies the served HTML and
  worker agree. The visible tab polls every three seconds, passes a
  new digest to the existing update check and offers Reload to update
  after activation. The worker owns compatibility and waiting rules.
  A release hint cannot install software from the receiver. Never
  point the laptop at the receiver as the app origin.
- The default origin is https://jeremysball.github.io and app path
  /webllm/. For a private test set TABRUN_ORIGIN and TABRUN_APP together.
  Keep host and browser clocks within two minutes. The LAN protocol
  uses AES-GCM, direction-specific labels, random 96-bit nonces,
  response binding and a bounded replay window. HTTP metadata remains
  visible to the network. Rotate the LAN key by restarting the LAN
  service with a new key.

## Isolated development

For a local test only, build the app and start server.mjs. Run the
collector and use agent.mjs push to rebuild and verify the served
files before announcing on loopback. paired-browser.mjs is an optional
disposable Chromium tab which clicks the same guarded button. Never
run it on a user's profile. Its browser must be installed with the
matching playwright-core CLI. No LAN service is needed for local mode.

To exercise encrypted Chat diagnostics with a simulated WebNN model, run
`test/lan-chat-diagnostics.test.mjs` in a disposable Linux network namespace
with loopback up and a private IPv4 assigned to it. Set
`LAN_DIAGNOSTICS_TEST_IP` to that address and `CHROMIUM_PATH` to the test
browser. The test creates its own temporary collector, receiver and keys.
Do not run it in the host network namespace.

Run node --test test/debug-link.test.mjs test/benchmark-loop.test.mjs.
After node build.mjs, run node --test test/paired-update.test.mjs in a
disposable checkout. The test makes a second real build.
For two-host testing use a dedicated LAN receiver with the test origin
http://127.0.0.1:18774. Set LAN_TEST_ADDRESS and LAN_TEST_KEY in the
browser test environment. Run node --test --test-reporter=spec
test/lan-update.test.mjs and place the exact ANNOUNCE digest without
newline into that test receiver's separate marker file. This simulates
publication without changing the hosted app. Remove the test marker
and rotate the test key afterward.
