# Use the Web UI from your phone

English | [中文](remote-access.zh.md)

The agent runs on the computer that starts `dsh web`; the phone is only a remote browser for that same Web UI. Sessions, files, and commands stay on the computer. This guide covers the two supported ways to connect a phone.

## On the same network (LAN)

1. Choose a signing secret and start the server with the pairing gate:

   ```sh
   DSH_REMOTE_SECRET=<a long random string, at least 16 characters> dsh web --host 0.0.0.0 --remote-auth
   ```

   On Windows PowerShell, set the variable first: `$env:DSH_REMOTE_SECRET="..."` and then run `dsh web --host 0.0.0.0 --remote-auth`.

2. The terminal prints the pairing line: a six-digit code and the machine's `/pair` URLs (loopback plus each LAN address, e.g. `http://192.168.1.4:3080/pair`).

3. On the phone, open the printed LAN URL. The first request is refused `401`, the app navigates to the pairing page, and entering the printed code stores a session cookie. A successful pairing redirects into the app. The code stays valid for 10 minutes, and the cookie for 7 days.

4. The computer's own browser never pairs and keeps working as before. Settings, credentials, and native dialogs stay available only on the computer itself.

If the phone cannot reach the server, check that the computer's firewall allows the port for the local network.

## From anywhere (tunnel)

A tunnel keeps the loopback bind and forwards the port; the pairing gate then guards the requests that arrive with the tunnel's Host.

With Tailscale installed and logged in on both devices:

```sh
tailscale serve --bg 3080
```

`tailscale serve status` shows the URL (like `https://<machine>.<tailnet>.ts.net:3080`). Start dsh with that authority trusted, plus the pairing gate:

```sh
dsh web --trusted-host <machine>.<tailnet>.ts.net --remote-auth
```

The phone opens the Tailscale URL and pairs with the printed code. The tailnet is private, so a public exposure never exists.

With cloudflared, a named tunnel whose ingress sets `originRequest.httpHostHeader: 127.0.0.1` rewrites the Host back to loopback and works with an unmodified `dsh web`; requests then pass the trust fence as loopback. Any other tunnel must pass its public authority with `--trusted-host`.

## Security posture

The `/api` browser-trust fence (DNS-rebinding and cross-site defense) runs first; the pairing check runs strictly after it. Loopback requests are exempt from pairing, and the privileged methods (settings, credentials, native dialogs) stay loopback-only even for a paired phone. LAN serving is plain HTTP until a tunnel or reverse proxy terminates HTTPS; the pairing cookie carries `Secure` only over an encrypted connection. Revoking every paired phone means rotating `DSH_REMOTE_SECRET` and restarting the server.

## Continue

- [Use the Web UI](./index.md)
- [Configure models](./providers.md)
