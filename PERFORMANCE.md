# Bankshot performance measurements

The sustained fire and repeatable snapshot traffic sections use the current build. The local controls, simulation and browser workload sections document earlier runs. Gameplay and art have changed since those measurements.

## Ten players under sustained fire

**The server sent 97.51% fewer WebSocket bytes with the binary stream than with JSON** in a 60.01-second local match with ten independent clients. Players steered and held fire in Free for All with respawns enabled. The test included the countdown, game updates, score changes, heartbeats and latency checks.

Two non-host clients watched the same fight. One used the previous JSON format and one used the current binary stream. They received 8,783,122 and 218,594 bytes respectively. All 1,790 common updates matched after accounting for JSON's treatment of signed zero. Multiplying each seat's measured rate by ten gives **5,269.07 MB/h with JSON and 131.14 MB/h with binary** for the whole room.

At that rate, an illustrative 5 GB outbound budget covers about **38.1 room-hours** with binary or 0.95 with JSON. Allow extra capacity for asset downloads, joining, reconnects and transport overhead. The extrapolation assumes all players refresh to the current client. This local measurement cannot predict a hosting invoice or internet latency.

## Repeatable snapshot traffic

Each row uses five 30-second Free for All replays with respawns and seeds 1 through 5. AI supplies repeatable movement and firing for every slot. The projection gives each slot a separate WebSocket connection. Real server bots use no outbound connection. The table counts only server snapshots and their WebSocket headers, in decimal MB. It includes the opening snapshot of each replay, regular movement updates and immediate updates on all knockouts, including self-hits. It excludes scores, lobby traffic, heartbeats and static assets.

| Players | JSON, MB/h per room | Binary, MB/h per room | Reduction |
| ---: | ---: | ---: | ---: |
| 2 | 120.28 | 5.11 | 95.75% |
| 5 | 587.75 | 23.17 | 96.06% |
| 10 | 2,374.21 | 81.27 | 96.58% |

The replay and sustained-fire test have different firing patterns and count different messages. Two independent replays produced identical byte counts. With ten players, the mean snapshot shrank from 2,133.85 to 73.04 bytes per recipient. The two runs recorded median encoding times of 16.20 and 16.04 microseconds for JSON and 3.03 and 2.99 microseconds for binary. Each median covers seven timed passes after two warmups.

The server sends changed fields, reuses the snapshot body across players who have the same history and sends scores separately from the room layout. Both endpoints use exactly the same arithmetic for predictable motion. Any difference uses the original 64-bit value. Clients receive full snapshots every five seconds, on round boundaries and after skipped updates. Updated clients can also decode changes one tick apart when a knockout falls between movement updates. Older clients receive full snapshots for those intervals.

In a separate stress test, ten scripted players held fire for 3,600 ticks on each of five maps, using seeds 1 through 5 and the live benchmark's steering pattern every six ticks. Compared with the binary stream at commit `f6ca7a1`, the current stream sent **40.82% fewer snapshot bytes** per recipient, from 1,514,638 to 896,304. It delivered 9,572 snapshots instead of 9,175 because self-hits now go out immediately. Each decoded snapshot matched the simulation.

## Local controls

I measured the time from a keydown event to the first canvas draw showing the change in headless Chrome. Each build played eight two-player matches with a proxy adding 120 ms of delay in each direction. Median round trips were 254.9 ms before and 260.7 ms after. The measurements exclude monitor refresh and do not measure server confirmation.

| Action | Original median | With prediction |
| --- | ---: | ---: |
| Move | 276.3 ms | 5.8 ms |
| Turn | 281.1 ms | 5.4 ms |
| Fire | 274.4 ms | 6.9 ms |

All 24 inputs in the updated build appeared on the first draw after the keypress. Actual timings depend on the device, frame rate and connection.

The browser immediately previews your tank and shots. It uses the same movement, reload, wall and ricochet rules as the server. On each update it replays pending controls, smooths small position corrections and leaves other players on the normal interpolation timeline. It limits prediction to 24 ticks (400 ms) during stalls. The server decides hits, eliminations, pickups and scores.

The numbers above include three extra bytes per snapshot for the last processed input number and remaining reload time. In the ten-player replay this adds 3.34 MB of payload per room-hour. If a connection skips entire reloads, its recovery snapshot can carry four additional bytes per missed volley, up to 60 bytes. The replay assumes no skipped updates. Input numbers add two bytes per command, bringing keyboard and touch payloads to three bytes and mouse commands with aim coordinates to 19 bytes.

## Simulation

Local Node.js 24.18.0 results show the median microseconds spent in one simulation step. Each workload ran seven paired seeds of 2,900 ticks with respawns, after warmup. The benchmark alternates which version runs first. Timing excludes socket work, drawing and the initial arena build.

| Workload | Before, µs | After, µs | Less time |
| --- | ---: | ---: | ---: |
| 10 scripted players | 22.00 | 7.75 | 64.8% |
| 1 player and 9 bots in Free for All | 46.05 | 13.11 | 71.5% |
| 1 player and 9 bots on teams | 48.31 | 13.73 | 71.6% |

The earlier Beast Hunt timings included ticks after the Beast died and are excluded here. The current benchmark starts a new round after each defeat and measures 2,900 active ticks per seed. Creating the next arena is excluded from the timer.

The server checks nearby walls first, caches maze routes and reuses scratch space for AI decisions. This adds a small per-room cache. Scoring reads current tanks directly, avoiding copies on ticks when nothing is transmitted.

## Browser workload and downloads

| Metric | Before | After | Reduction |
| --- | ---: | ---: | ---: |
| HUD updates requested by the timer | 923 | 265 | 71.3% |
| Canvas fill calls | 1,447,831 | 1,013,159 | 30.0% |
| Interpolation time per 28,800 calls | 26.54 ms | 18.58 ms | 30.0% |
| Meshes per garage tank | 226–264 | 26 | 88.5–90.2% |
| Home screen with 3D preview | 2.67 MB | 1.52 MB | 42.9% |
| Same assets plus both remaining maps | 7.05 MB | 4.89 MB | 30.7% |

Rendering counts come from a 60-second replay with ten bots, seed 4762, 30 snapshots and 60 render calls per second. The HUD still samples every 65 ms. The interpolation benchmark ran in Node. These are workload measures. Browser FPS and GPU time were not measured.

The download comparison uses response body sizes from the original production build and the new server with Brotli and lossless WebP. It includes the HTML, JavaScript, CSS, two Latin fonts, SVGs, and the indicated environments. The same home screen set uses 1.56 MB with gzip and WebP. Without compression support it uses 2.68 MB. The 3D module is loaded separately and remains the largest JS file at 584 kB uncompressed, 120 kB with Brotli. The build checks decoded pixels against each original PNG. The server retains the original files for compatibility and caches files with versioned names.

## Checks and reproduction

- Run `npm test` for the current test count and results. The suite covers movement, game rules, packet precision, missed updates, reconnects and all six mode and respawn combinations.
- A comparison with `f6ca7a1` covered all three modes with respawns on and off. Simulation snapshots and kill credits matched on all 36,000 ticks across 90 rounds.
- Across 180 paired matches, the previous and optimized simulations produced identical snapshots and kill credits for 330,451 ticks. The current network replay checked all 13,725 decoded snapshots for exact equality.
- The client replay matched 10,800 interpolated frames and 329 audio cues. The 3D checks compared 181,312 triangles across the tank models. Coordinates and normals agreed within 0.000000135.
- Both the Windows production server and the Linux Docker image passed ten-client sessions with a reconnect and an HTTP polling client.

Run these commands from the project directory with Node.js 24.

```sh
npm ci
npm run build
npm test
npm run benchmark
npm run benchmark:sim
```

To time two builds side by side, pass the previous compiled simulation to the last command.

```sh
npm run benchmark:sim -- ../previous/build/shared/simulation.js
```

With the local production server running, `npm run benchmark:live` creates a temporary ten-player room for about one minute and removes its players afterward. It honors the server's `PORT` setting. Each live run has a fresh maze. Timing and traffic vary with hardware, match activity and connection quality.
