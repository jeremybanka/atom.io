pnpm exec atom-io-devtools snapshot http://127.0.0.1:4319 --filter todo
pnpm exec atom-io-devtools get http://127.0.0.1:4319 'todo("a")'
pnpm exec atom-io-devtools trace http://127.0.0.1:4319 visibleTodos
pnpm exec atom-io-devtools record http://127.0.0.1:4319 --for 5
