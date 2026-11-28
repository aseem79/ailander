---
title: Rules
description: What goes where, what is published, and how to describe what you add.
tags: [rules, core]
---
- Put reusable things in `public/assets/`: `instructions/`, `skills/`, `scripts/`, `apps/`, `knowledge/`, `content/`.
- When you learn something worth keeping (a mistake, a fix, a preference), add a short dated note to `public/assets/learnings/`.
- Never write secrets, credentials or personal data into `public/`. Everything there is published, including messages in `public/inbox/`.
- Every file and folder you add is registered with a **title, description and prompt**, so others can find it and agents know how to use it.
  Set them in the folder's `META.json` (`"files": {"name.md": {"title": "...", "description": "...", "prompt": "..."}}`), or in a Markdown file's front matter.
  The prompt is what an agent reads about the file in its system prompt; for a small Markdown file it defaults to the file itself.
- Prefer small, well-named, self-describing files.
