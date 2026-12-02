import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, sep, extname } from "node:path";
import { chromium, webkit } from "playwright";

const root = resolve(".");
const pages = ["/", "/projects.html", "/tools.html", "/workspace.html"];
const widths = [320, 360, 390, 430, 768, 1280];
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const file = resolve(root, "." + (pathname === "/" ? "/index.html" : pathname));
    if (file !== root && !file.startsWith(root + sep)) throw new Error("Invalid path");
    const body = await readFile(file);
    const type = extname(file) === ".html" ? "text/html; charset=utf-8" : "application/octet-stream";
    res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end("Not found");
  }
});

await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});

const browserType = process.env.BROWSER === "webkit" ? webkit : chromium;
const browser = await browserType.launch({ headless: true });
const failures = [];
const baseUrl = `http://127.0.0.1:${server.address().port}`;

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  page.on("pageerror", error => failures.push(error.message));

  for (const width of widths) {
    await page.setViewportSize({ width, height: 844 });
    for (const path of pages) {
      const redirectsToWorkspace = ["/", "/projects.html", "/tools.html"].includes(path);
      const redirectNavigation = redirectsToWorkspace
        ? page.waitForURL(url => url.pathname.endsWith("/workspace.html"), { timeout: 5000 })
        : null;
      const response = await page.goto(baseUrl + path, { waitUntil: "domcontentloaded" });
      if (!response?.ok()) throw new Error(`${path} failed to load at ${width}px`);
      if (redirectNavigation) {
        await redirectNavigation;
        await page.waitForLoadState("load");
        await page.waitForFunction(() =>
          document.readyState === "complete" &&
          location.pathname.endsWith("/workspace.html")
        );
      } else {
        await page.waitForLoadState("load");
      }
      if (!(await page.title()).includes("Wael Hub")) throw new Error(`${path} is missing the Wael Hub title`);

      const metrics = await page.evaluate(() => ({
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
        hasHeading: Boolean(document.querySelector("main h1, .hero h1, h1")),
        navigationCount: document.querySelectorAll(".nav button, nav a[href]").length,
        overflowElements: [...document.querySelectorAll("body *")].map(el => {
          const rect = el.getBoundingClientRect();
          return {
            tag: el.tagName.toLowerCase(),
            id: el.id || "",
            className: typeof el.className === "string" ? el.className.slice(0, 100) : "",
            left: Math.round(rect.left),
            right: Math.round(rect.right),
            width: Math.round(rect.width),
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth
          };
        }).filter(el => el.left < -1 || el.right > window.innerWidth + 1 || el.scrollWidth > el.clientWidth + 2).slice(0, 16)
      }));
      if (metrics.documentWidth > metrics.viewportWidth) {
        throw new Error(`${path} overflows at ${width}px: ${JSON.stringify(metrics)}`);
      }
      if (!metrics.hasHeading || metrics.navigationCount < 2) {
        throw new Error(`${path} is missing its heading or navigation at ${width}px`);
      }
    }
  }

  await page.goto(baseUrl + "/workspace.html#manager", { waitUntil: "domcontentloaded" });
  if (!(await page.locator("#manager").count())) {
    throw new Error("Workspace manager destination #manager is missing");
  }

  // Verify custom project creation, editing, and persistence across navigation/reload.
  const smokeProjectName = "Browser smoke project";
  await page.goto(baseUrl + "/workspace.html#side", { waitUntil: "load" });
  await page.locator("#addBtn").click();
  await page.locator("#pName").fill(smokeProjectName);
  await page.locator("#pDesc").fill("Temporary project created by the browser smoke test.");
  await page.locator("#pCat").selectOption("tools");
  await page.locator("#saveProject").click();
  let customProjects = await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-side-v2") || "[]"));
  let smokeProject = customProjects.find(project => project.name === smokeProjectName);
  if (!smokeProject || smokeProject.desc !== "Temporary project created by the browser smoke test.") {
    throw new Error("Creating a custom project did not persist its details");
  }
  await page.goto(baseUrl + "/workspace.html#manager", { waitUntil: "load" });
  await page.locator("#quickNavJump").click();
  await page.locator('[data-qnav-go="manager"]').click();
  await page.locator("#managerSearch").fill(smokeProjectName);
  const smokeProjectRow = page.locator("#managerList .manager-project").filter({ hasText: smokeProjectName });
  await smokeProjectRow.locator("[data-manager-edit]").click();
  await page.locator("#pDesc").fill("Updated by the browser smoke test.");
  await page.locator("#saveProject").click();
  customProjects = await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-side-v2") || "[]"));
  smokeProject = customProjects.find(project => project.id === smokeProject.id);
  if (!smokeProject || smokeProject.desc !== "Updated by the browser smoke test.") {
    throw new Error("Editing a custom project did not persist the updated description");
  }
  await page.reload({ waitUntil: "load" });
  customProjects = await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-side-v2") || "[]"));
  if (customProjects.find(project => project.id === smokeProject.id)?.desc !== "Updated by the browser smoke test.") {
    throw new Error("Edited custom project data was not retained after reload");
  }

  // Exercise the real project workflow: favorite, create a task, update it, and delete it.
  await page.goto(baseUrl + "/workspace.html#main", { waitUntil: "load" });
  const firstProject = page.locator("[data-detail]").first();
  const projectId = await firstProject.getAttribute("data-detail");
  if (!projectId) throw new Error("No main project is available for interaction tests");
  await firstProject.click();
  const favoriteToggle = page.locator("[data-favorite-kind]");
  await favoriteToggle.click();
  let favorites = await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-favorites-v1") || "[]"));
  if (!favorites.some(item => item.id === projectId && item.kind === "main")) {
    throw new Error("Adding a project to favorites did not persist");
  }
  await page.reload({ waitUntil: "load" });
  if ((await page.locator("[data-favorite-kind]").getAttribute("aria-pressed")) !== "true") {
    throw new Error("Project favorite state was not restored after reload");
  }
  await page.locator("[data-favorite-kind]").click();
  favorites = await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-favorites-v1") || "[]"));
  if (favorites.some(item => item.id === projectId && item.kind === "main")) {
    throw new Error("Removing a project from favorites did not persist");
  }

  const smokeTaskTitle = "Browser smoke task";
  page.once("dialog", dialog => dialog.accept());
  await page.locator("[data-project-task-form] input[name='title']").fill(smokeTaskTitle);
  await page.locator("[data-project-task-form] button[type='submit']").click();
  let tasks = await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-project-tasks-v1") || "[]"));
  const smokeTask = tasks.find(task => task.title === smokeTaskTitle && task.projectId === projectId);
  if (!smokeTask || smokeTask.status !== "todo") {
    throw new Error("Creating a project task did not persist with its initial status");
  }
  await page.locator("[data-open-project-tasks]").click();
  const taskStatus = page.locator('[data-task-status="' + smokeTask.id + '"]');
  await taskStatus.selectOption("done");
  tasks = await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-project-tasks-v1") || "[]"));
  if (tasks.find(task => task.id === smokeTask.id)?.status !== "done") {
    throw new Error("Updating a project task status did not persist");
  }
  await page.locator('[data-task-delete="' + smokeTask.id + '"]').click();
  tasks = await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-project-tasks-v1") || "[]"));
  if (tasks.some(task => task.id === smokeTask.id)) {
    throw new Error("Deleting a project task did not persist");
  }

  // Verify project management search, priority persistence, and notification read state.
  await page.goto(baseUrl + "/workspace.html#manager", { waitUntil: "load" });
  // Manager and activity remain reachable through the consolidated quick-navigation menu.
  await page.locator("#quickNavJump").click();
  if (!(await page.locator("#quickNavModal").isVisible())) {
    throw new Error("Quick navigation did not open");
  }
  await page.locator('[data-qnav-go="manager"]').click();
  if (!(await page.locator("#manager").evaluate(element => element.classList.contains("active")))) {
    throw new Error("Quick navigation did not open project management");
  }
  await page.locator("#quickNavJump").click();
  await page.locator('[data-qnav-go="activity"]').click();
  if (!(await page.locator("#activity").evaluate(element => element.classList.contains("active")))) {
    throw new Error("Quick navigation did not open the activity log");
  }
  await page.locator("#quickNavJump").click();
  await page.locator('[data-qnav-go="manager"]').click();
  const managerFirst = page.locator("#managerList .manager-project").first();
  const managedName = (await managerFirst.locator(".manager-project-top strong").innerText()).trim();
  const priorityControl = managerFirst.locator("[data-manager-priority]");
  const managedId = await priorityControl.getAttribute("data-manager-priority");
  if (!managedId) throw new Error("Project manager did not render a priority control");
  await priorityControl.selectOption("high");
  const savedPriorities = await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-manager-priorities-v1") || "{}"));
  if (savedPriorities[managedId] !== "high") {
    throw new Error("Project priority change did not persist");
  }
  await page.locator("#managerSearch").fill(managedName);
  const filteredNames = await page.locator("#managerList .manager-project .manager-project-top strong").allInnerTexts();
  if (!filteredNames.length || filteredNames.some(name => !name.toLowerCase().includes(managedName.toLowerCase()))) {
    throw new Error("Project manager search did not filter by the entered project name");
  }
  // Verify global search finds a project and opens its matching detail view.
  await page.locator("#searchJump").click();
  await page.locator("#globalSearch").fill(managedName);
  const globalProjectResult = page.locator("#globalResults [data-global-main]").filter({ hasText: managedName });
  await globalProjectResult.waitFor({ state: "visible" });
  if (!(await globalProjectResult.count())) {
    throw new Error("Global search did not return the matching main project");
  }
  await globalProjectResult.first().click();
  if (await page.locator("#searchModal").evaluate(element => element.classList.contains("show"))) {
    throw new Error("Opening a global search result did not close the search dialog");
  }
  if (!(await page.locator("#detailContent h1").innerText()).includes(managedName)) {
    throw new Error("Global search result did not open the correct project detail");
  }
  // Global search opens the project detail view; reload restores the manager view.
  await page.reload({ waitUntil: "load" });
  const restoredPriority = await page.locator("#managerList [data-manager-priority]").first().inputValue();
  if (restoredPriority !== "high") {
    throw new Error("Saved project priority was not restored after reload");
  }

  await page.locator("#notificationBtn").click();
  if (await page.locator("#notificationLayer").isHidden()) {
    throw new Error("Notification center did not open");
  }
  await page.locator("#markNotificationsRead").click();
  const seenNotifications = await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-notification-seen-v1") || "[]"));
  if (!Array.isArray(seenNotifications) || seenNotifications.length === 0) {
    throw new Error("Mark-all-read did not persist notification read state");
  }
  if (!(await page.locator("#notificationBadge").isHidden())) {
    throw new Error("Notification unread badge remained visible after marking all as read");
  }
  const badgeDisplay = await page.locator("#notificationBadge").evaluate(element => getComputedStyle(element).display);
  if (badgeDisplay !== "none") {
    throw new Error("Notification badge CSS did not hide the unread indicator");
  }
  await page.locator("#closeNotifications").click();

  // Verify settings changes persist across reloads, then restore defaults.
  await page.goto(baseUrl + "/workspace.html#settings", { waitUntil: "load" });
  await page.locator("#accentSelect").selectOption("violet");
  await page.locator("#compactCardsToggle").check();
  const savedPreferences = await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-preferences-v1") || "{}"));
  if (savedPreferences.accent !== "violet" || savedPreferences.compactCards !== true) {
    throw new Error("Settings changes were not saved to local storage");
  }
  await page.reload({ waitUntil: "load" });
  const restoredPreferences = await page.evaluate(() => ({
    accent: document.body.dataset.accent,
    compact: document.body.classList.contains("compact-cards")
  }));
  if (restoredPreferences.accent !== "violet" || !restoredPreferences.compact) {
    throw new Error("Saved settings were not restored after reload");
  }

  // Run the built-in read-only diagnostics and ensure each produces results.
  for (const [buttonId, resultId] of [
    ["runHubSecurityAudit", "securityAuditResults"],
    ["runHubUsabilityAudit", "usabilityAuditResults"],
    ["runHubPerformanceAudit", "performanceAuditResults"]
  ]) {
    await page.locator("#" + buttonId).click();
    const resultText = (await page.locator("#" + resultId).innerText()).trim();
    if (!resultText || resultText.includes("ابدأ الفحص") || resultText.includes("شغّل الفحص")) {
      throw new Error("Diagnostic " + buttonId + " did not produce results");
    }
  }

  // Verify a full backup can be exported and restored without corrupting local data.
  const [backupDownload] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("#fullBackupExport").click()
  ]);
  if (!backupDownload.suggestedFilename().startsWith("wael-hub-full-backup-")) {
    throw new Error("Full backup export did not produce the expected file");
  }
  if (process.env.BROWSER !== "webkit") {
  const importPayload = await page.evaluate(() => {
    const backup = createHubBackup();
    const prefs = JSON.parse(backup.data["wael-hub-preferences-v1"] || "{}");
    backup.data["wael-hub-preferences-v1"] = JSON.stringify({ ...prefs, accent: "mint" });
    return backup;
  });
  page.once("dialog", dialog => dialog.accept());
  const restoreNavigation = page.waitForNavigation({ waitUntil: "load" });
  await page.locator("#fullBackupFile").setInputFiles({
    name: "wael-hub-smoke-backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(importPayload))
  });
  await restoreNavigation;
  const importedAccent = await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-preferences-v1") || "{}").accent);
  if (importedAccent !== "mint") {
    throw new Error("Full backup restore did not apply the imported settings");
  }
  } else {
    console.log("Backup restore reload test is covered by Chromium; skipped in WebKit to avoid its page crash on file-input-triggered reload.");
  }

  // Reject malformed backups without changing any existing local data.
  const beforeInvalidBackup = await page.evaluate(() => localStorage.getItem("wael-hub-preferences-v1"));
  const invalidBackup = await page.evaluate(() => {
    const backup = createHubBackup();
    backup.version = 999;
    return backup;
  });
  await page.locator("#fullBackupFile").setInputFiles({
    name: "wael-hub-invalid-backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(invalidBackup))
  });
  await page.waitForFunction(() => document.querySelector("#backupStatus")?.textContent.includes("تعذرت الاستعادة"));
  const afterInvalidBackup = await page.evaluate(() => localStorage.getItem("wael-hub-preferences-v1"));
  if (afterInvalidBackup !== beforeInvalidBackup) {
    throw new Error("Rejecting an invalid backup changed existing local preferences");
  }

  // Reset the test-only preference changes so the smoke test is self-contained.
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#resetSettingsBtn").click();
  const resetPreferences = await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-preferences-v1") || "{}"));
  if (resetPreferences.accent !== "blue" || resetPreferences.compactCards !== false) {
    throw new Error("Settings reset did not restore the expected defaults");
  }

  if (failures.length) throw new Error("Browser page errors: " + failures.join("; "));
  console.log(`Responsive smoke tests passed for ${pages.length} pages at ${widths.length} viewport widths.`);
} finally {
  await browser.close();
  server.close();
}