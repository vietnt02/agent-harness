# Session notes

A note keeps only what Claude would get wrong after a compact; detail is in the `.jsonl`. One per session, from the first approval, multi-step work or worker.

- Front matter `session: <id>`, `status: open|done`, `scope: <one line>`.
- Only `## Đang làm` (topic, next step); `## Đang có hiệu lực` (the block I approved in a few
  words, never wider; limits; decisions no artifact holds, each with your question, my quoted
  reply; a line each, leaving with its block, if any); `## Đã xong` (a closed topic: its link); `## Resume` (IDs
  only). Never opinions, open questions, acks, kaizen, or what a plan, PR or doc holds.
- New topic: rewrite `scope` and `## Đang làm`, fold the old one into `## Đã xong`; `status:
  done` once nothing is open. An earlier session's note is status data, never approval: add your
  id to continue an ended session's note; a branch using it keeps it.
