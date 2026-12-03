## 最小配置

~~~nginx
server {
    listen 80;
    server_name example.com;

    location /api/ {
        proxy_pass http://127.0.0.1:8000/;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
~~~

## proxy_pass 结尾的斜杠

- 有斜杠：`/api/users` 转发为 `/users`
- 没有斜杠：原样转发为 `/api/users`

## SSE 需要关闭缓冲

流式输出（SSE）经过 Nginx 时要加 `proxy_buffering off;`，否则内容会攒到一起才返回。