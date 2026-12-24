# Avisos de terceiros

O model-autoswitch não instala, não chama e não exige nenhum outro plugin. O item abaixo é só a origem de mecanismos adaptados e reescritos aqui.

## cache-tax

- Origem: <https://github.com/karanb192/cache-tax>, commit `6fddfeb41dbcf605af83ed17b3a77ef1a11dd5ed` (v2.7.1).
- Adaptado em `hooks/keepwarm.ts` e `core/cache.ts`: ping com o prefixo da conversa, um por vez; resposta descartada quando a conversa andou; parada quando o recibo não mostra leitura do cache; economia creditada só depois do prazo original.
- Licença:

```
MIT License

Copyright (c) 2026 Karan Bansal

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
