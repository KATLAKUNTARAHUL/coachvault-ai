# CoachVault AI

A local-first retrieval-augmented generation system for executive coaching. It screens meeting transcripts before indexing them, keeps coaching frameworks separate from verbatim voice examples, and uses SQL similarity gates to decide when a question has enough evidence for a reply.

![n8n](https://img.shields.io/badge/n8n-workflows-EA4B71)
![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16-336791)
![pgvector](https://img.shields.io/badge/pgvector-HNSW-315B75)
![Ollama](https://img.shields.io/badge/Ollama-local%20inference-222222)
![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED)

Built for a GenX technical assessment and documented as a portfolio project.

## Architecture

```mermaid
flowchart TD
  T["Mock transcripts"] --> B["First 40 + last 20 turns"]
  B --> C["Ollama classification + JSON validation"]
  C --> A{"Client Coaching and confidence >= 0.80?"}
  A -->|No| R["PostgreSQL rejection archive"]
  A -->|Yes| F["Frameworks and verbatim coach excerpts"]
  F --> E["BGE-M3 embedding and upsert"]
  E --> V["PostgreSQL + pgvector HNSW vault"]
  Q["Question webhook"] --> G{"Greeting?"}
  G -->|Yes| S["Static reply"]
  G -->|No| X["BGE-M3 query embedding"]
  X --> K["Cosine SQL with separate gates"]
  V --> K
  K --> Z{"Any qualifying evidence?"}
  Z -->|No| N["Exact fallback"]
  Z -->|Yes| L["Few-shot local Ollama synthesis"]
  L --> O["Validate draft and return answer with sources"]
```

## Key features

- **Ingestion firewall.** Bounded sampling avoids overlapping turns. A real n8n Switch sends only confirmed coaching sessions into the embedding path. Rejections are archived without embeddings.
- **Dual-stream indexing.** One 1,024-dimensional vector per framework combines a search question, conceptual takeaway, and transcript-derived topic anchors. Voice chunks preserve the coach's words in 400–700 characters. Stable IDs and transactional upserts support repeat ingestion.
- **Hard retrieval gates.** PostgreSQL admits up to two frameworks at 0.70 and two voice excerpts at 0.65. Greetings bypass the database. Zero-match queries bypass generation.
- **Grounded output.** Positive few-shot prompts separate concepts from voice examples. Responses identify their sources and distinguish a generated draft from a stored-evidence fallback.

## Quickstart on Windows

1. Clone the repository with `git clone <repository-url>` and open the cloned folder in PowerShell. If you already have the project files, open their folder.
2. Start Docker Desktop with its WSL 2 engine. Confirm that `docker compose version` prints a version and `docker info` lists a server. The GenX-supplied fixture is bundled at `data/mock_transcripts.json`. [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/)
3. Generate unique local secrets, start the services, then download the two local models.

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts/setup-local.ps1
   docker compose config --quiet
   docker compose up -d
   docker compose ps
   docker compose exec ollama ollama pull qwen2.5:1.5b
   docker compose exec ollama ollama pull bge-m3
   docker compose exec ollama ollama list
   ```

   The encryption key and database password are in the Git-ignored `.env` file. Keep it private and retain it across restarts. The local models require no API key. Docker publishes only n8n on localhost. The database and model server are available inside the Docker network. [Qwen2.5 1.5B](https://ollama.com/library/qwen2.5%3A1.5b) · [BGE-M3](https://ollama.com/library/bge-m3)

4. Open [n8n on localhost](http://localhost:5678) and create your local owner account on the setup screen. Enter your own details and a private password. Import `ingestion_firewall.json` and `gated_retrieval.json` from the `workflows` folder using **Import from File** in the editor.
5. Open **Upsert Knowledge** and create a **Postgres** credential with the settings below. Reuse it on **Archive Rejection** and **Gated Cosine Search**. Save both workflows.

   | Field | Value |
   | --- | --- |
   | Host | `postgres` |
   | Database | `coaching` |
   | User | `coaching` |
   | Password | Value after `POSTGRES_PASSWORD=` in your local `.env` |
   | Port | `5432` |
   | SSL | Disable for this local Docker network |

6. In **Ingestion Firewall**, click **Execute workflow** and wait until both database branches complete. In **Gated Retrieval**, click **Publish** to enable the production webhook on your local instance.
7. Send a question from PowerShell. The response includes the route and, for a grounded answer, source session IDs and similarity scores.

   ```powershell
   Invoke-RestMethod -Method Post -Uri http://localhost:5678/webhook/coaching `
     -ContentType application/json -Body '{"question":"How should I approach an underperforming VP?"}'
   ```

PostgreSQL runs `init.sql` the first time it creates its data volume. `docker compose stop` stops the services and preserves stored data. `docker compose up -d` starts them again.

## Quickstart on macOS and Linux

Use Docker with Compose and check that `openssl version` prints a version. From the project folder, run `sh scripts/setup-local.sh` to create the private `.env` file. The script preserves an existing `.env`. Run the Docker Compose and Ollama commands in step 3 above, then follow steps 4–6 in the browser. Use `.env.example` to see the required variable names. Send a test question with:

```sh
curl --fail-with-body http://localhost:5678/webhook/coaching \
  -H 'Content-Type: application/json' \
  --data '{"question":"How do I set standards for my team without micromanaging?"}'
```

## Verified regression results

| Check | Observed result |
| --- | --- |
| Offline suite and export synchronization | 14 tests passed. Generated exports matched the workflow source. |
| Ingestion and repeat ingestion | Two coaching sessions accepted and two archived. Six vectors and zero duplicates. |
| Live coaching retrieval | Six of six questions retrieved the expected framework across both accepted sessions. One answer was generated and five used the stored takeaway. |
| Safeguards | Greeting skipped SQL. The unrelated query returned the exact fallback before synthesis. Live checks blocked unsupported advice and a copied historical deadline. |

[Execution IDs, scores and the four-case smoke test](verification/regression-summary.md)

<details>
<summary>n8n workflow and execution screenshots</summary>

![Ingestion Firewall workflow](verification/ingestion-workflow.png)
![Gated Retrieval workflow](verification/retrieval-workflow.png)
![Ingestion execution](verification/ingestion-execution.png)
![Greeting bypass execution](verification/greeting-execution.png)
![Generated coaching path](verification/coaching-execution.png)
![Zero-match circuit breaker](verification/off-domain-execution.png)

</details>

### Repeat local checks

```powershell
powershell -ExecutionPolicy Bypass -File scripts/verify-live.ps1 -Check snapshot
powershell -ExecutionPolicy Bypass -File scripts/verify-live.ps1 -Check retrieval
```

In n8n, open the relevant executions to confirm which nodes ran. The greeting execution should end at **Static Reply**. The database question should end at **No Match Reply**. Check that the coaching answer accurately reflects the retrieved framework as well as citing SES-102.

To regenerate the exports and repeat the offline tests:

```powershell
node scripts/build-workflows.mjs
node scripts/build-workflows.mjs --check
node --test scripts/workflows.test.mjs
```

## Optional Groq synthesis

The default [Gated Retrieval](workflows/gated_retrieval.json) workflow remains local-only. The optional [Gated Retrieval (Groq)](workflows/gated_retrieval_groq.json) export is inactive on import and uses the separate `/webhook/coaching-groq` endpoint. Classification, transcript processing, embeddings, PostgreSQL and the gates continue to run locally.

1. Create a key in a Groq Free Plan project. In local n8n, create a **Header Auth** credential with header name `Authorization` and value `Bearer YOUR_KEY`. Enter the actual key only in n8n. [Groq API Keys](https://console.groq.com/keys)
2. Import the optional workflow. Attach the local **Postgres** credential to **Gated Cosine Search** and the same **Header Auth** credential to **Synthesize Coaching Answer** and **Review Coaching Grounding**. Publish the workflow locally only after authorizing the external transfer.
3. Send a JSON request with one `question` field to `http://localhost:5678/webhook/coaching-groq`. To keep all requests local, continue using `/webhook/coaching`. Unpublish the optional workflow when the evaluation is complete.

If the key works directly against Groq but the existing **CoachVault Groq Free Tier** credential returns 401, run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\set-groq-credential.ps1` from the project folder. Paste the same complete key at the masked prompt, without the Bearer prefix. The script supports Windows PowerShell 5.1 and PowerShell 7. It validates the key against the model-list endpoint without sending evidence, then writes the proper header through n8n's credential import using the existing credential ID.

Groq receives the question, matching framework takeaways and voice excerpts, and the generated draft for review. The full transcript files, rejection archive, and embeddings stay local. Greeting and zero-match branches terminate before the HTTP nodes. A matched question can use two Groq requests. Both use strict JSON schemas. The second runs only after a completed draft and checks whether its advice is supported by the evidence. The final Code node rejects recognizable calendar instructions and falls back when the review or shape check fails. Model review can miss semantic errors, so generated answers still require evaluation against their sources.

## Architectural reflections

**Why gate in SQL?** Each retrieved row has to meet a measurable cutoff before it can reach the generator. An empty result takes a separate workflow branch, so the fallback is deterministic and costs no generation time. A prompt asking the model to say “I don't know” leaves that decision to the same model that writes the answer. Similarity is an estimate of relevance, so the final answer still needs to be checked against the supporting text.

**What changes with HNSW `ef_search`?** A larger value makes the index explore more candidates during a search. That usually improves recall and costs more query time and computation. A smaller value is faster but can miss relevant rows, especially when a stream filter removes some of the candidates. For four small transcripts, PostgreSQL may choose a sequential scan, which checks every row. At scale, measure recall against an exact search and compare query latency before choosing a setting.

## Security and privacy

- The default inference path runs locally. Docker publishes n8n on loopback and keeps PostgreSQL and Ollama on the Compose network.
- Generate secrets locally and keep the environment file, n8n credentials, database volumes and raw execution exports out of source control.
- Keep the optional provider workflow inactive unless you have permission to send the question and matching evidence to Groq. Treat real transcripts and execution history as private data.
- The webhook is intended for local demonstration. Public deployment would require authentication, transport security, abuse controls and a data retention policy.

## Dataset and licensing

GenX supplied the mock dataset for its technical assessment. The unchanged file is included at `data/mock_transcripts.json` as a required assessment deliverable. The [dataset notice](data/README.md) records its verified checksum. No independent license or broader redistribution rights are claimed for the dataset.

Project licensing is deferred. Dependencies and model assets are obtained separately under their own terms.

## Known limitations

- Verification used four simulated sessions. The observed matches describe that test set and do not establish broader accuracy or throughput.
- The small local model often uses the stored takeaway and may produce generic phrasing. Similarity and output checks cannot establish that every recommendation is supported.
- Switching local models takes time on CPU-only hardware. Framework and voice relevance are measured separately, so many questions retrieve a framework alone.

## Roadmap

- Add a publishable synthetic evaluation set with labeled in-domain and off-domain questions.
- Expand grounding tests and measure recall on a larger corpus while retaining the assessment gates for this release.
- Document a deployment profile with authentication, monitoring and retention controls.
