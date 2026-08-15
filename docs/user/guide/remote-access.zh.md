# 用手机使用 Web UI

[English](remote-access.md) | 中文

agent（智能体）运行在启动 `dsh web` 的那台电脑上；手机只是同一 Web UI 的远程浏览器。会话、文件和命令都在电脑上。本指南介绍两种受支持的手机连接方式。

## 同一网络（局域网）

1. 选定签名密钥，并带上配对门禁启动服务：

   ```sh
   DSH_REMOTE_SECRET=<a long random string, at least 16 characters> dsh web --host 0.0.0.0 --remote-auth
   ```

   在 Windows PowerShell 里先设置变量：`$env:DSH_REMOTE_SECRET="..."`，再运行 `dsh web --host 0.0.0.0 --remote-auth`。

2. 终端会打印配对行：一个 6 位配对码和本机的 `/pair` 地址（回环地址加每个局域网地址，例如 `http://192.168.1.4:3080/pair`）。

3. 手机打开打印出的局域网地址。第一次请求会被 `401` 拒绝，应用自动跳转到配对页，输入打印的配对码后写入会话 cookie；配对成功会重定向进应用。配对码 10 分钟内有效，cookie 有效 7 天。

4. 电脑自己的浏览器永远不用配对，一切照旧。设置、凭据和原生对话框仍然只能在电脑本机使用。

如果手机连不上服务，请检查电脑防火墙是否允许该端口对内网开放。

## 任意网络（隧道）

隧道保持回环绑定并把端口转发出去；配对门禁随后守护以隧道 Host 到达的请求。

在两端设备都安装并登录 Tailscale 后：

```sh
tailscale serve --bg 3080
```

`tailscale serve status` 会显示 URL（形如 `https://<主机名>.<tailnet>.ts.net:3080`）。让 dsh 信任该 authority，并开启配对门禁：

```sh
dsh web --trusted-host <machine>.<tailnet>.ts.net --remote-auth
```

手机打开 Tailscale URL，用打印的配对码完成配对。tailnet 是私有的，因此不存在公网暴露。

使用 cloudflared 时，命名隧道在 ingress 里设置 `originRequest.httpHostHeader: 127.0.0.1` 可把 Host 改写回回环，无需修改 `dsh web` 即可工作——这类请求以回环身份通过信任围栏。任何其他隧道都必须用 `--trusted-host` 声明其公网 authority。

## 安全姿态

`/api` 浏览器信任围栏（DNS 重绑定与跨站防御）先执行，配对检查严格在其之后执行。回环请求免于配对，特权方法（设置、凭据、原生对话框）即使对已配对的手机也仍仅限本机。局域网访问在隧道或反向代理终结 HTTPS 之前是明文 HTTP；配对 cookie 仅在加密连接上携带 `Secure`。吊销所有已配对手机的方法是轮换 `DSH_REMOTE_SECRET` 并重启服务。

## 继续阅读

- [使用 Web UI](./index.md)
- [配置模型](./providers.md)
