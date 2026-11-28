# Regression evidence

The local test stack used n8n 2.49.8, PostgreSQL 16.16, pgvector 0.8.7, and Ollama 0.40.18. This summary identifies executions without including source excerpts or raw execution exports.

| Check | Recorded evidence |
| --- | --- |
| Offline suite | 14 tests passed. Export synchronization and Compose configuration also passed. |
| Ingestion | Execution #109 classified SES-101 and SES-102 as Client Coaching, SES-103 as Internal Operations, and SES-104 as Sales Discovery. All four confidences were 0.95. Only the two coaching sessions reached embeddings. |
| PostgreSQL | Two frameworks and four coach-only voice excerpts. Six 1,024-dimensional vectors, zero duplicate chunks after repeat ingestion, and an HNSW cosine index. |
| Greeting | Execution #110 ended at Static Reply without embeddings, SQL, or synthesis. |
| Off-domain | Execution #117 ended at No Match Reply and returned `No documented coaching frameworks match this topic.` without synthesis. |
| Voice-only safety | Execution #118 retrieved a voice sample at 0.664729. The output check withheld a draft that reused a historical deadline. |
| Scripted smoke test | Executions #119–#122 passed greeting, both frameworks, and exact no-match checks. |

## Final framework retrieval

| Execution | Test question | Session | Similarity | Result |
| --- | --- | --- | ---: | --- |
| #111 | How should I give feedback to a VP whose work is slipping? | SES-102 | 0.716267 | Stored takeaway |
| #112 | How do I tell whether my VP is overloaded or the role has outgrown them? | SES-102 | 0.718712 | Stored takeaway |
| #113 | How should I approach an underperforming VP? | SES-102 | 0.724201 | Generated |
| #114 | How can I reduce surveillance and set clear exit criteria for my team? | SES-101 | 0.715903 | Stored takeaway |
| #115 | How do I keep deadlines clear without being controlling? | SES-101 | 0.737006 | Stored takeaway |
| #116 | How do I set standards for my team without micromanaging? | SES-101 | 0.785753 | Stored takeaway |

The generated response in #113 named Table and Shoulder Test and suggested distinguishing structural and capacity issues. The output guard substituted stored evidence in #111 and #112, where the drafts added unsupported actions.

The README screenshots were captured from the workflow editors and genuine earlier regression executions #81, #84, #85, and #89. Only the account avatar area was redacted. The results above come from the final reindexed vault.
