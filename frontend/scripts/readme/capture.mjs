// Takes the README screenshots from the real app. Only the model is scripted.
// Start it with run.sh, which also starts a throwaway database, API and frontend.
import assert from "node:assert/strict"
import http from "node:http"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "@playwright/test"

const here = path.dirname(fileURLToPath(import.meta.url))
const images = path.resolve(here, "../../../img")
const { README_WEB, README_API, README_MODEL_PORT } = process.env
const MODEL = "gpt-5.6-luna"

const DRAFT =
  "Small models now run on a laptop.\n\nYour data stays on your machine, and the bill is zero.\n\nWhat would you run locally first?"
const NOTE =
  "Rooftop Garden Club. Which beds need water this week. Soil moisture measured on Monday at 7 am; under 30% gets water first. Tomatoes 24%, Tuesday. Basil 41%, Friday. Peppers 28%, Tuesday. Mint 55%, next week."

/** Pick the scripted reply for one request to the model. */
function reply({ messages }) {
  const system = String(messages[0]?.content ?? "")
  if (system.startsWith("Create a faithful transcription"))
    return { text: JSON.stringify({ text: NOTE, uncertainty: "" }) }
  if (system.startsWith("Inspect the user's request"))
    return { text: JSON.stringify(readiness(messages[1].content)) }
  if (system.startsWith("You are a thread naming assistant"))
    return {
      text: JSON.stringify(messages).includes("tomatoes")
        ? "Beds to Water First"
        : "Post About Small Models",
    }
  const lastUser = messages.findLastIndex(({ role }) => role === "user")
  if (JSON.stringify(messages[lastUser]).includes("beds"))
    return {
      text: "Water the **tomatoes** (24%) and the **peppers** (28%) on Tuesday. Both are under the 30% limit.\n\nThe basil can wait until Friday, and the mint until next week.",
    }
  const toolCalls = messages
    .slice(lastUser)
    .filter(({ role }) => role === "tool").length
  if (toolCalls === 0)
    return { tool: "get_latest_scraped_trends", args: { limit: 3 } }
  if (toolCalls === 1)
    return { tool: "save_draft_post", args: { content: DRAFT, platform: "x" } }
  return {
    text: "I picked the biggest trend, small models on laptops, and saved this draft for X.",
  }
}

function readiness(content) {
  const { notes, pending_frames: pending } = JSON.parse(content).browser_context
  return {
    decision: notes.length || !pending.length ? "ready" : "read_next",
    evidence_ids: notes.slice(0, 1).map(({ id }) => id),
    requires_complete: false,
    answer_basis: "browser",
  }
}

function chunksOf({ text, tool, args }) {
  if (tool) {
    const call = { name: tool, arguments: JSON.stringify(args) }
    const id = `call_${tool}`
    return [
      { tool_calls: [{ index: 0, id, type: "function", function: call }] },
    ]
  }
  return text.match(/.{1,12}/gs).map((content) => ({ content }))
}

function serveModel(request, response) {
  if (request.url.endsWith("/models"))
    return response.end(JSON.stringify({ data: [{ id: MODEL }] }))
  let body = ""
  request.on("data", (part) => {
    body += part
  })
  request.on("end", () => {
    const payload = JSON.parse(body)
    const answer = reply(payload)
    const base = { id: "demo", created: 0, model: MODEL }
    const reason = answer.tool ? "tool_calls" : "stop"
    if (!payload.stream) {
      const message = { role: "assistant", content: answer.text }
      const choices = [{ index: 0, message, finish_reason: reason }]
      response.setHeader("content-type", "application/json")
      return response.end(
        JSON.stringify({ ...base, object: "chat.completion", choices }),
      )
    }
    response.setHeader("content-type", "text/event-stream")
    const send = (delta, finish_reason = null) =>
      response.write(
        `data: ${JSON.stringify({
          ...base,
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta, finish_reason }],
        })}\n\n`,
      )
    send({ role: "assistant", content: "" })
    for (const delta of chunksOf(answer)) send(delta)
    send({}, reason)
    response.end("data: [DONE]\n\n")
  })
}

const model = http.createServer(serveModel).listen(Number(README_MODEL_PORT))
const browser = await chromium.launch({
  channel: "chrome",
  args: ["--auto-select-tab-capture-source-by-title=README demo page"],
})
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    colorScheme: "dark",
  })
  const login = await context.request.post(
    `${README_API}/api/v1/login/access-token`,
    {
      form: {
        username: process.env.FIRST_SUPERUSER,
        password: process.env.FIRST_SUPERUSER_PASSWORD,
      },
    },
  )
  assert(login.ok(), "Log in to the demo account")
  const { access_token: token } = await login.json()
  await context.addInitScript((value) => {
    localStorage.setItem("access_token", value)
    localStorage.setItem("vite-ui-theme", "dark")
  }, token)

  const page = await context.newPage()
  page.setDefaultTimeout(12_000)
  const shoot = async (name) => {
    await page.mouse.move(700, 5)
    await page.waitForTimeout(800)
    await page.screenshot({ path: path.join(images, `${name}.png`) })
    console.log(`img/${name}.png`)
  }
  const open = (route) =>
    page.goto(`${README_WEB}${route}`, { waitUntil: "networkidle" })
  const ask = async (question) => {
    await page.getByPlaceholder("Ask anything").fill(question)
    await page.keyboard.press("Enter")
  }

  await open("/home")
  await page.getByText("Shipped scheduled posts").waitFor()
  await shoot("timeline")

  await open("/social-accounts")
  await page.getByText("Connected Accounts").waitFor()
  await shoot("connected-accounts")

  await open("/ai")
  await ask("What is trending? Draft a post for X about the biggest one.")
  await page.getByText("saved this draft for X").waitFor()
  await page.getByText("What would you run locally first?").waitFor()
  await page.getByText(/^Worked for/).click()
  await shoot("chat")

  const source = await context.newPage()
  await source.goto(`file://${path.join(here, "source.html")}`)
  await page.bringToFront()
  await open("/ai")
  await page.getByRole("button", { name: /new (chat|thread)/i }).click()
  await page
    .getByRole("button", { name: "Add attachment or browser tab" })
    .click()
  const read = page.waitForResponse(
    (response) =>
      response.url().endsWith("/ai/observation/read") && response.ok(),
    { timeout: 35_000 },
  )
  await page.getByRole("menuitem", { name: "Browser tab", exact: true }).click()
  await read
  await ask("Which beds should I water first?")
  await page.getByText("mint until next week").waitFor()
  await page.getByText("Generating").waitFor({ state: "detached" })
  await shoot("shared-tab")
} finally {
  await browser.close()
  model.close()
}
