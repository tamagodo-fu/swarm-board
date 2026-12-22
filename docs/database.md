# DB の構成

swarm-board の状態は、すべて DB にあります。既定は手元の SQLite のファイル `~/.local/state/swarm-board/board.db` で、`SWARM_BOARD_DATABASE_URL` を設定すると Postgres を使います。どちらも同じ表の形です。SQLite では、Org ごとにファイルを分けることもできます([Org ごとの台帳と、Org の引っ越し](org-ledgers.md))。分けた後も表の形は同じで、`orgs` の `ALL` の行が全 Org をまたぐ Chief of Staff の会話を持ちます。表の形は `migrations/` の `.sql` が決め、DB を開く時に足りない migration が流れます。

## ER 図

どの表にも `org_id` があり、Org をまたいで読みません。図を読みやすくするため、`orgs` への線と `org_id` の列は省いています。

```mermaid
erDiagram
  projects ||--o{ tasks : "project_id"
  tasks ||--o{ tasks : "parent_id(親タスク)"
  tasks ||--o{ task_relations : "task_id / related_task_id"
  tasks ||--o{ events : "task_id"
  events |o--o| events : "undoes_event_id(取り消し)"
  tasks ||--o{ runs : "task_id"
  runs ||--o{ leases : "run_id"
  tasks ||--o{ asks : "task_id"
  runs |o--o{ asks : "run_id"
  asks |o--o{ grants : "source_ask_id"
  tasks ||--o{ effects : "task_id"
  projects ||--o{ handoffs : "project_id"
  initiatives |o--o{ initiatives : "parent_key(親)"
  initiatives |o--o{ tasks : "initiative_key"
  initiatives ||--o{ initiative_projects : "initiative_key"
  projects ||--o{ initiative_projects : "project_id"
  initiatives ||--o{ initiative_updates : "initiative_key"

  tasks {
    text id PK
    text identifier "ACME-12"
    text state_name "Triage / Backlog / Todo / In Progress / In Review / Done / Canceled"
    int priority "0〜4"
    text definition "JSON: 成果・受け入れ基準・形"
    text output "提出された成果物"
    text initiative_key
    text project_id FK
    text parent_id FK
    int held_by_hand "人が作業中と決めた"
    text put_off_at "後回しにした時刻"
    text resume_on "On Hold から Todo に戻す日 (YYYY-MM-DD)"
    integer resume_after "1: 先行がすべて終わったら On Hold から Todo に戻す"
    int version "楽観ロック"
  }
  events {
    text id PK
    int seq "Org の中の通し番号"
    text type "comment / approved_output / ..."
    text actor_kind "human / agent / system"
    text body
    text data "JSON"
    text undoes_event_id FK
  }
  runs {
    text id PK
    text agent "claude-code / codex / grok / cursor-carbon / cursor-neon / copilot-carbon / copilot-neon"
    text herdr_pane
    text session_id
    text status
  }
  leases {
    text id PK
    text run_id FK
    text expires_at "心拍で延びる"
    text released_at
  }
  asks {
    text id PK
    text kind "question / permission"
    text payload "JSON"
    text status
    text answer
  }
  grants {
    text id PK
    text scope
    text content_hash "許可した中身"
    text expires_at
  }
  effects {
    text id PK
    text kind "外への書き込み"
    text status
  }
  handoffs {
    text id PK
    text text "判断ルール"
    text source_event_ids "元になった判断"
    text retired_at
  }
  initiatives {
    text key PK
    text name
    text owner
    text status "Proposed〜Canceled"
    text target_date
    text parent_key
    int imported "取り込んだもの"
  }
  initiative_updates {
    text id PK
    text health "On track / At risk / Off track"
    text body
    text state "下書き / 承認 / 棄却"
  }
  projects {
    text id PK
    text name "リポジトリのフォルダ名"
  }
  task_relations {
    text id PK
    text type
  }
  initiative_projects {
    text initiative_key PK
    text project_id PK
  }
```

## 表ごとの役割

| 表 | 持つもの |
|---|---|
| `orgs` | Org。タスクの番号(`task_seq`)と経緯の通し番号(`event_seq`)の数え役も兼ねる |
| `projects` | project(タスクを進めるリポジトリのフォルダ名) |
| `tasks` | タスク。状態・優先度・定義・提出された output |
| `task_relations` | タスク同士のつながり(先行 `blocks`・関連・重複) |
| `events` | 経緯。追記だけで、書き換えない。人の操作は `undoes_event_id` で取り消しを記録する |
| `runs` | agent の 1 回の実行(どの herdr の pane か、どのセッションか) |
| `leases` | 実行中の確保。agent の心拍で延び、途切れると runner がタスクを戻す |
| `asks` | agent から人への質問と許可の依頼 |
| `grants` | 人が出した許可。許可した中身のハッシュと期限を持つ |
| `effects` | 外への書き込みの予約(今は使わない) |
| `handoffs` | 判断ルール。人の判断から作り、元の判断を指す |
| `initiatives` | Initiative。取り込んだものは `imported` が立ち、画面では編集しない |
| `initiative_projects` | Initiative にまとめて付けた project |
| `initiative_updates` | Initiative の更新(weekly report)。下書きも承認後も残る |
| `agents` | Org で使う agent の種類と設定 |
| `schema_migrations` | 流した migration の記録 |
| `events_fts`・`handoffs_fts` | 経緯と判断ルールの全文検索の索引(SQLite の FTS5) |
