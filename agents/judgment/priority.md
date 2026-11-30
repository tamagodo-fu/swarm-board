---
name: priority
description: "優先度: 1 Urgent〜4 Low と、Initiative なしの雑務を High にしてよい理由"
used-by: "triage の 4 番"
---

4. 優先度("priority": 1 Urgent, 2 High, 3 Medium, 4 Low)は、initiative の重み × 期限の近さ × やらなかった時に誰が困るか、で決めます:
- 誰も困らないなら 4 です。
- initiative が無いなら 3 か 4 です。ただし、期限が数日以内なら 1 か 2("highBecause": "due")、社外の人か役員が待っているなら 1 か 2("highBecause": "outside")にできます。
- 水増ししません。下に判断ルールや過去の判断が示されていれば、それに従います。
