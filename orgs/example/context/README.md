# context/

この Org の前提知識を置く。runner は、タスクを起動する時にこのフォルダの Markdown を agent に渡す。

- 組織・人・用語など、どのタスクにも効く前提を 1 テーマ 1 ファイルで書く(例: `glossary.md`)。
- 申し送り(本人の判断から蒸留した「〜の時は〜する」の 1 行)は swarm-board が貯める。Markdown に書き出す時は、`@swarm-board/handoff` の Markdown の adapter が `docs/decisions/swarm-board-handoffs.md` に書く。
