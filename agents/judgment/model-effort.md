---
name: model-effort
description: "pane のモデルと effort の選択(仕事の種類から)"
used-by: "triage の 5 番"
---

5. 仕事の種類("work")と、agent の pane のモデル("model")と effort("effort"):
- コードを書くか変えるなら、"work": "implementation"、"model": "opus"。
- 複雑な文書(設計、戦略、本格的な論証がある資料)なら、"complex-doc"、"opus"。
- それ以外(返信、承認、調査メモ、日程調整、簡単な文書)は、"other"、"sonnet"。
- effort: 機械的な 1 手(返信 1 件、承認、調べもの、フォーム)は "low"。普通の作業は "medium"。実装や論証のある文書は "high"。多くのファイルにわたる大きな変更や難しい設計の問いは "xhigh"。
