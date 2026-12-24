<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="frontend/public/assets/images/LinkX-logo-light.svg">
    <img src="frontend/public/assets/images/LinkX-logo.svg" alt="LinkX" width="220">
  </picture>
</p>

<p align="center">
  Write a post once, and send it to LinkedIn and X from your own machine.<br>
  Behind it is a research question: <b>what may an AI agent do in your browser?</b>
</p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/status-finished-2ea44f" alt="Status: finished">
  <a href="https://github.com/sponsors/AchuAshwath"><img src="https://img.shields.io/badge/Sponsor-AchuAshwath-ea4aaa?logo=github" alt="Sponsor"></a>
</p>

![The LinkX posts page: three drafts, and counts of drafts, scheduled, posted and failed posts](img/posts.png)

> [!WARNING]
> LinkX is a research project. Its X integration controls a real browser, which can get an account suspended. Read [Is this allowed?](#is-this-allowed) before you connect one.

## Two ways to use a website

LinkedIn has an official API for posting, and LinkX uses it. For X, LinkX does not use the paid API. That led to two experiments, and both are in this repository.

```mermaid
flowchart LR
    subgraph B["System B: the agent only looks"]
        direction LR
        B1[You] -->|browse as usual| B2[Your browser tab] --> B3[any website]
        B2 -.->|shared video of the tab| B4[LinkX chat]
    end
    subgraph A["System A: the agent acts"]
        direction LR
        A1[LinkX] -->|moves the mouse, types, clicks| A2[Chrome with your saved login] --> A3[x.com]
    end
```

| | System A: acts | System B: only looks |
|---|---|---|
| What it does | Publishes posts and reads trends on X | Answers questions about a tab that you share |
| What it can touch | The page, through Playwright | Nothing. It gets pictures of the tab |
| When a site changes | A selector breaks, and [a small graph repairs it](#when-x-changes-a-button) | There are no selectors to break |
| What it costs | An account at risk | A vision model reads each picture and can misread it |

## What it looks like

**Ask the chat agent for a post.** It writes a draft, saves it and checks it against the platform's limits. You can open each tool call.

![The chat agent used three tools, draft_social_post, save_draft_post and validate_post_constraints, and shows the saved draft](img/chat.png)

**Share a tab and ask about it.** The preview at the bottom left is the shared tab. LinkX has only seen pictures of it.

![A shared Wikipedia page in a small preview, and a chat answer about the problem that MCP solved](img/shared-tab.png)

<sub>This picture is staged: the app and the shared page are real, but the answer was written in advance and not by the model shown.</sub>

**Connect your accounts.** LinkedIn uses OAuth. X uses a Chrome profile that you log in to by hand.

![The connected accounts page, with LinkedIn marked OAuth 2.0 API and X marked Browser Profile](img/connected-accounts.png)

<sub>The other screenshots show the author's own LinkX, with real posts and a real saved chat. A draft card always shows the latest text of the draft, so it can differ from the model's first version.</sub>

## How it works

```mermaid
flowchart TB
    UI["React app<br/>timeline, posts, chat"]
    API["FastAPI"]
    SCHED["Scheduler<br/>checks every 30 seconds"]
    PUB["publish_post()"]
    AGENT["Chat agent<br/>LangGraph, 12 tools"]
    READ["Tab reader<br/>System B"]
    BROWSER["Browser engine<br/>System A"]
    PG[("PostgreSQL<br/>posts, trends, chats")]
    REDIS[("Redis<br/>LinkedIn tokens, scheduler lock")]
    LLM["Any OpenAI-compatible model"]
    LI["LinkedIn API"]
    X["x.com"]

    UI --> API
    API --> PUB
    API --> AGENT
    API --> READ
    SCHED --> PUB
    PUB --> LI
    PUB --> BROWSER
    AGENT --> BROWSER
    BROWSER --> X
    AGENT --> LLM
    READ --> LLM
    API --> PG
    SCHED --> PG
    SCHED --> REDIS
```

### Publishing on time

A post moves through fixed states, and code rejects any other move ([`post_state_machine.py`](backend/app/services/post_state_machine.py)).

```mermaid
stateDiagram-v2
    [*] --> draft
    draft --> scheduled: pick a time
    draft --> publishing: post now
    scheduled --> publishing: time is due
    publishing --> published: platform accepted it
    publishing --> scheduled: 429, 5xx or network error
    publishing --> failed: other error, or no retries left
    failed --> publishing: you press retry
    published --> [*]
```

- **Two workers do not pick up the same post.** The scheduler takes a Redis lock and claims rows with `FOR UPDATE SKIP LOCKED`.
- **Scheduled posts retry after a temporary error,** such as a 429 or a 5xx, with a growing wait. An expired X login fails at once. [Known limits](#known-limits) lists where retries go wrong.
- **A crash does not lose a post.** A post that is stuck in `publishing` for 15 minutes goes back into the retry flow.

Code: [`scheduler.py`](backend/app/services/scheduler.py), from [#151](https://github.com/AchuAshwath/LinkX/pull/151).

### Posting on X without the API

1. **You log in once, by hand**, in a normal Chrome window. The login stays in a profile folder on your machine ([how sessions work](docs/SESSION_BOOTSTRAP.md)).
2. LinkX opens Chrome with that folder, goes to the home page and checks that it is still logged in.
3. It moves the mouse along a curve, and types with uneven timing and small corrected mistakes.
4. It clicks Post and reads the new post's ID from X's own response.

The curve is a cubic Bézier with two random control points. This chart, from [#194](https://github.com/AchuAshwath/LinkX/pull/194), shows how far the mouse is from a straight line during an 800 px move (median of 1,000 moves):

```mermaid
xychart-beta
    title "Distance from a straight line"
    x-axis "Progress of the move (%)" [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]
    y-axis "Pixels" 0 --> 40
    line [0, 5.4, 17.9, 30.1, 35.9, 36.7, 36.7, 31.0, 18.3, 5.2, 0]
```

This makes the bot harder to notice. It does not make it allowed.

Code: [`x_posts.py`](backend/app/services/x_posts.py) and [`browser/`](backend/app/services/browser).

### When X changes a button

LinkX finds each button by one exact name in the page, kept in [`x_selectors.json`](backend/app/services/browser/selectors/x_selectors.json). If that name is gone, it does not guess. It runs this graph:

```mermaid
flowchart LR
    S([start]) --> C["capture_dom<br/>strip the page"]
    C --> D["diagnose_dom<br/>model suggests selectors"]
    D -.->|login page, captcha, rate limit| E([stop])
    D --> V["verify_candidates<br/>try each on the live page"]
    V -.->|none is visible| E
    V --> P["apply_patch<br/>save the one that works"]
    P --> F([continue posting])
    style D stroke:#1d9bf0,stroke-width:3px
```

Only the blue step uses a model. **The model suggests, and code checks.** A suggestion with high confidence still has to exist and be visible on the page.

Code: [`self_healing_graph.py`](backend/app/services/agentic/self_healing_graph.py), from [#91](https://github.com/AchuAshwath/LinkX/pull/91).

### Reading a shared tab

```mermaid
sequenceDiagram
    actor You
    participant App as LinkX in your browser
    participant API as LinkX API
    participant Model as Vision model
    You->>App: share a tab, then scroll
    loop each time the view changes
        App->>API: one JPEG
        API->>Model: transcribe this picture
        Model-->>App: a text note
    end
    You->>App: ask a question
    App->>API: question, notes and unread pictures
    loop until there is enough to answer
        API->>Model: is this enough?
        Model-->>API: read_next, ready or insufficient
    end
    API->>Model: answer from the notes
    Model-->>You: streamed answer
```

- **The check cannot write the answer.** It returns only `read_next`, `ready` or `insufficient`. The normal chat agent then writes the reply.
- **Pictures and notes are temporary.** They are never saved with the chat. Stop sharing, or reload, and they are gone.
- **The memory is small on purpose.** Notes are limited to 32 KiB, and older ones are summarised.
- **Text on a page is not an instruction.** Before a tool changes anything, code checks that your own message asked for it. The check is simple and refuses when it is unsure.

Why not plain text recognition? In a test on a page with two columns, Apple Vision got the words right but read straight across the columns ([test report](docs/observation/evidence/native-ocr-final-2026-10-19/REPORT.md)).

The full rules are in the [implementation contract](docs/observation/IMPLEMENTATION-CONTRACT.md). Code: [`backend/app/observation/`](backend/app/observation) and [`frontend/src/observation/`](frontend/src/observation), from [#182](https://github.com/AchuAshwath/LinkX/pull/182) to [#191](https://github.com/AchuAshwath/LinkX/pull/191).

### The agent graphs

Each job is a small LangGraph graph in [`agentic/`](backend/app/services/agentic). Not all of them are connected to the app.

| Graph | What it does | Used by |
|---|---|---|
| Chat agent | Picks from 12 tools: trends, drafts, scheduling, account status | The app |
| Scraping | Opens X Explore, reads topics and their posts, saves them | The app |
| Curation | Gathers context, drafts, refines, saves | The app |
| Draft refinement | Checks length and rules, rewrites up to twice | Curation |
| Session recovery | Finds and closes pop-ups that block the page | Scraping, verification |
| Self-repair | Replaces a broken selector | Posting on X |
| Posting, verification | Publishes, then looks for the post on your profile | Demo scripts only |
| Trend to draft, publish and verify | Chains the graphs above | Demo scripts only |

## Is this allowed?

**System A: no.** LinkedIn's [user agreement](https://www.linkedin.com/legal/user-agreement) (section 8.2) forbids using "bots or other unauthorized automated methods to access the Services". LinkX posts to LinkedIn through the official API instead. On X it does control a browser, which X's developer rules forbid too ([section 3.1](docs/RESEARCH.md#31-clausebyclause-breakdown)). A curved mouse path does not change that.

**System B: not clearly.** Earlier versions of this README said that no terms of service cover software that reads your own screen. **That was wrong.** The same section also forbids "software, devices, scripts, robots or any other means or processes to scrape or copy the Services". That covers the copying, not only the way in.

What System B does change is detection. The website sees your normal visit and nothing else. So the open question is where helping you read turns into copying.

[`docs/RESEARCH.md`](docs/RESEARCH.md) has the longer analysis, and [`ETHICS.md`](ETHICS.md) has the rules for using this code. Neither is legal advice.

## Known limits

- **Posting to both platforms can miss X.** If LinkedIn succeeds and X then fails, the scheduler's retry marks the post as published and never tries X again.
- **A retry can publish the same post twice.** If the platform accepts a post but its answer is lost, or the server stops before it saves the post's ID, LinkX sends the post again.
- **Retries are miscounted.** The design is three retries, after 1, 2 and 4 minutes. In practice a 429 gets one retry, after 2 minutes. Some errors that will never pass, such as a token that LinkedIn rejects, get all three.
- **Like, repost and comment counts are invented** for published posts that have no real numbers ([`utils.ts`](frontend/src/utils.ts)). LinkX does not read them from the platforms.
- **Publishing does not check your profile afterwards.** The verification graph exists, but only the demo scripts use it.
- **Self-repair checks that an element is visible, not that it is the right one.** It has only been shown on selectors that were broken on purpose.
- **Shared-tab reading has not been measured on real websites.** Its tests use controlled pages. It needs desktop Chrome and a single API process, and the pictures go to the model provider you configure.
- **Chat needs the frontend and API on one address.** The Vite dev server handles this. The Docker setup uses two addresses and has no proxy for chat.

## Run it

You need [Docker](https://www.docker.com), [uv](https://docs.astral.sh/uv/), [Bun](https://bun.sh) and Google Chrome.

```bash
git clone https://github.com/AchuAshwath/LinkX.git
cd LinkX

cat > .env.local <<'EOF'
POSTGRES_SERVER=localhost
REDIS_URL=redis://localhost:6379/0
FRONTEND_HOST=http://localhost:4000

# Any OpenAI-compatible endpoint. To read a shared tab, the model must accept images,
# and LiteLLM must list its name with token limits and vision support.
AI_API_BASE=http://127.0.0.1:8317/v1
OPENAI_API_COMPATIBLE_BASE_URL=http://127.0.0.1:8317/v1
OPENAI_API_COMPATIBLE_API_KEY=your-key
AI_MODEL=openai/your-model
EOF

bun install
bun run dev:local
```

Open <http://localhost:4000>. The first login is `FIRST_SUPERUSER` and `FIRST_SUPERUSER_PASSWORD` from [`.env`](.env). Change the default passwords and `SECRET_KEY` before anyone else can reach the server.

| To do this | Read this |
|---|---|
| Connect LinkedIn | [`docs/LINKEDIN_SETUP.md`](docs/LINKEDIN_SETUP.md) |
| Log in to X | [`docs/SESSION_BOOTSTRAP.md`](docs/SESSION_BOOTSTRAP.md) |
| Work on the code | [`development.md`](development.md) and [`AGENTS.md`](AGENTS.md) |
| Deploy it | [`deployment.md`](deployment.md) |

Run the checks and tests:

```bash
bun run check                             # lint and types, frontend and backend
(cd backend && uv run pytest tests/)      # needs Postgres and Redis
(cd frontend && bun run test:unit)
```

## Find your way around

| Path | What is there |
|---|---|
| [`backend/app/services/`](backend/app/services) | Scheduler, publishing, chat, browser engine and agent graphs |
| [`backend/app/observation/`](backend/app/observation) | The tab reader's API, limits and readiness check |
| [`backend/scripts/`](backend/scripts) | Demos that show each graph in a visible browser |
| [`frontend/src/`](frontend/src) | The React app |
| [`docs/observation/`](docs/observation) | Experiments, recordings and results for System B |
| [`docs/specs/`](docs/specs) | The original design notes |

**Built with** FastAPI, SQLModel, PostgreSQL, Redis, LangGraph, Playwright, React, TanStack Router and Query, Tailwind CSS and shadcn/ui.

## How it was built

```mermaid
timeline
    2026 January to March : LinkedIn posting (#18)
    July : Browser logins and posting on X (#53, #64)
    August : Agent graphs and self-repair (#91 to #104)
    September : Chat with tools, images and branches (#109 to #138)
    October : Reliable scheduler (#151) : First shared-tab demo (#164)
    November : Streamed answers from a shared tab (#191)
    December : Finished
```

## Thanks and license

LinkX started from the [FastAPI full-stack template](https://github.com/fastapi/full-stack-fastapi-template). It is free to use under the [MIT license](LICENSE). If it helped you, you can [sponsor the work](https://github.com/sponsors/AchuAshwath).
