---
name: project
description: "タスクがどの project(リポジトリのフォルダ)のものか、またはどれでもないか"
used-by: "triage の 7 番、runner が project の無いタスクを起動する前"
---

7. project("project": agent が作業するリポジトリのフォルダ。一覧にある名前だけ):
- タスクに既にあるなら null。
- ある project が持つファイル、フォルダ、リポジトリがタスクに名指しされていれば、その project。
- 同じ initiative や話題の board のタスクが使っている project の仕事なら、その project。
- フォルダとその複製(タスク番号のような接尾辞が付いたもの)なら、元のフォルダ。
- どのリポジトリにも触れない雑務や、判別できない時は null。弱い似かよりから推測しません。
