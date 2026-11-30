---
name: project
description: Which project (repository folder) a task belongs to, or none
used-by: triage の 7 番、runner が project の無いタスクを起動する前
---

7. Project (the repository folder the agent works in; only a listed name):
- The task already has one → null.
- It names files, folders or a repository that one project holds → that project.
- It is the work of a project the board's tasks of the same initiative or subject use → that project.
- Of a folder and its copy (a suffix like a task number) → the original.
- A chore that touches no repository, or you cannot tell → null. Do not guess from a weak resemblance.
