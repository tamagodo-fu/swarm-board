---
name: initiative
description: "Initiative: どの Initiative を進めるか"
used-by: "triage の 1 番"
---

1. Initiative:
- タスクに initiative が既にある(タスク自身か project のもの)なら、そのままにします。
- Org の initiative(下の一覧)のどれかを直接進めるなら、その key をそのまま入れます。最も具体的なものを選びます(親より子の initiative)。
- それ以外は null です(雑務)。
