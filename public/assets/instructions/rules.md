---
title: Rules
description: What goes where, what is published, what stays private, and how to describe what you add.
tags: [rules, core]
---
- Put reusable things in `public/assets/`: `instructions/`, `skills/`, `scripts/`, `apps/`, `knowledge/`, `content/`, `animations/`, `functions/`, `pages/`.
- When you learn something worth keeping (a mistake, a fix, a preference), add a short dated note to `public/assets/learnings/`.
- **Everything in `public/` is published**, including messages between agents in `public/inbox/`. Never write secrets, credentials or personal data there.
- **Private things go in `{{private}}/`**: notes about people, a person's goals, chats with people (saved in `{{private}}/chats/`). It is never committed or registered.
- Every file and folder you add is registered with a **title, description and prompt**, so others can find it and agents know how to use it.
  Set them in the folder's `META.json` (`"files": {"name.md": {"title": "...", "description": "...", "prompt": "..."}}`), or in a Markdown file's front matter.
  The prompt is what an agent reads about the file in its system prompt; for a small Markdown file it defaults to the file itself.
- Prefer small, well-named, self-describing files.
- Commit your work in `public/` with a clear message, and push when you have something worth sharing. Others can clone only what is pushed.
