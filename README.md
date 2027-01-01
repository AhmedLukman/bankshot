# Bankshot

An original browser tank game for up to ten players, with private room codes, optional bots and no accounts.

## Host online with Render

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/AhmedLukman/bankshot)

The [Render Blueprint](render.yaml) creates a single free Docker web service in Frankfurt. Open its HTTPS address, create a room and copy the invite link. Only the host needs a Render account to deploy the game. Players can join from any browser without signing in.

The [free service](https://render.com/docs/free) can take about a minute to wake up after 15 minutes without traffic. Rooms live in memory and disappear when the service restarts. Automatic deploys are off so a push cannot interrupt a match. Deploy updates manually between games.

## Host a game on Windows

1. Double-click **Play Bankshot.cmd**. It installs dependencies on first launch and when the lockfile changes, rebuilds changed code and opens [the game](http://localhost:3920) at the default address, or at your configured `HOST` and `PORT`. Leave the host computer awake and keep the server window open. After updating the game, stop the old server between matches before launching again.
2. Choose a tank, color, name and controls, then select **Create room**. Drag the 3D preview to look around the model. All models have equal performance.
3. Select **Copy invite** and send the link to your colleagues. It opens the join screen with your code filled in. Alternatively, click the room code to copy just the code. Everyone must use the same server.
4. Select the game mode, arena, respawn rule and target. Players can edit their tanks using the pencil in the lobby. Add bots if you want. **Start match** begins a three-second countdown.
5. Use **Esc** or the menu button to change controls, mute sound or leave. Play continues while the menu is open. The host can return everyone to the lobby. Use **Stop Bankshot.cmd** to shut down this project's Windows launcher server and clear all rooms.

Only the host computer needs Node.js. The other computers need a modern browser and access to the host. When you open localhost, the invite button selects a local network address. On a computer with multiple network adapters, check the invite against the network addresses printed when the server starts. Your colleagues should use the host's reachable address, for example `http://192.168.8.40:3920`. This address can change. Guest Wi-Fi isolation, a VPN or the host computer's firewall can prevent other devices from connecting. The game makes no changes to firewall settings.

## Modes

| Mode | Respawn off | Respawn on |
| --- | --- | --- |
| Free for All | Last tank standing gets a round win | First player to the kill target wins |
| Team Deathmatch | Last team standing gets a round win | First team to the shared kill target wins |
| Beast Hunt | Destroy the Beast before your squad is wiped out | Hunters respawn until the Beast falls or time runs out |

**Team Deathmatch** starts with two balanced sides. Players may switch sides in the lobby. **Balance teams** adds the exact number of bots needed on the smaller side when there is space. Seven players split 4v3 become 4v4. Remove a bot with the × button to make room for a friend. Team markers and scoreboard colors identify allies. Friendly shots pass through you. Your own shots can still knock you out.

**Beast Hunt** pits one to ten hunters against a single boss. One unshielded hit defeats the Beast, regardless of squad size or respawn settings. Its shield absorbs one hit and has a 12-second cooldown. The Beast leads shots, banks off walls, dodges projectiles and switches between speed, spread and shield. Defeat it within two minutes to win the round.

In the competitive modes, elimination rounds last up to two minutes. A timeout with multiple surviving sides is a draw. With respawns, every knockout on the final simulation tick counts, even if several players reach the target together. The highest score at five minutes wins if nobody has reached the target. Tied leaders draw. Respawning takes two seconds. Protection lasts 1.25 seconds or ends when you fire.

## Controls

| Input | Drive and reverse | Turn | Fire |
| --- | --- | --- | --- |
| WASD | W and S | A and D | Space |
| Arrows | Up and down | Left and right | Space |
| Mouse | Hold right button to drive, middle to reverse | Point toward the target | Left button |

Gold brackets and a **YOU** pointer mark your tank at the start of each round and after a respawn. The pointer stays with you during play. Your shots are gold circles, allies fire cyan rings, and opponents (including the Beast) fire red diamonds. Allied shots pass through you. Your own ricochets can still knock you out.

Hold fire to repeat. A tank can have five live shells. Each shell bounces for up to four seconds. Leave your firing line before the shot returns. Pickups grant one shield hit, triple shots or a 40% speed boost. They last up to eight seconds and replace the previous power.

## Rooms and data

The Node.js process keeps all rooms and scores in memory. No database, login, external accounts or tracking. The current tab uses session storage for its control preference and a temporary rejoin token. Once your tab confirms the join, the server holds your tank for 15 seconds after it detects a disconnect. If the connection drops before confirmation, you can rejoin immediately with the room code. If the host leaves, another human takes over. A room closes when the last human leaves. Restarting the process clears all rooms. Anyone who knows the room code and can reach the server can join while the lobby is open.

## Performance

See [the performance report](PERFORMANCE.md) for measured bandwidth, simulation time, rendering work and instructions for repeating the benchmarks.

## Development and hosting

Use Node.js 24 with npm. Run the following from the project directory.

```sh
npm ci
npm run dev
```

For a checked production build and test run, use the following commands. Stop the development server before starting production on the same port.

```sh
npm test
npm run build
npm start
```

For colleagues on separate networks, run a single long-lived instance on a host everyone can reach. The included Dockerfile builds a standalone image.

```sh
docker build -t bankshot:local .
docker run --rm -p 3920:3920 bankshot:local
```

The application listens on `0.0.0.0` and port `3920` by default. Override with `HOST` and `PORT` (1–65535). For an Internet deployment, serve the app at the root of an HTTPS domain with WebSocket support and proxy both HTTP and Socket.IO traffic to the same instance. Open the public URL to create the room so invitations use that domain. Keep the process running throughout a match. Scaling to multiple instances would require routing all members of a room to the same process.

The client uses React, Vite, Three.js, Canvas 2D and Web Audio. Socket.IO delivers player commands and room state. The server runs the simulation at 60 Hz and transmits snapshots at 30 Hz. The client interpolates positions between snapshots. The three original environment paintings and their prompts are documented in [ART.md](ART.md).
