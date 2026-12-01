import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";

const html = await readFile(new URL("../index.html", import.meta.url));
const server = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(html);
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const address = server.address();
const url = `http://127.0.0.1:${address.port}/`;
const engine = process.env.BROWSER === "webkit" ? webkit : chromium;
const browser = await engine.launch({ headless: true });
const errors = [];
const checks = [];

const check = (condition, message) => {
  checks.push({ message, passed: Boolean(condition) });
  if (!condition) throw new Error(message);
};

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  page.on("pageerror", error => errors.push(error.message));
  const response = await page.goto(url, { waitUntil: "domcontentloaded" });
  check(response?.ok(), "Page responds successfully");
  check((await page.title()).includes("Wael Hub"), "Page title is present");
  check(await page.locator(".view.active").count() === 1, "Exactly one page view is active at startup");

  for (const width of [430, 390, 360, 320, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForTimeout(80);
    const metrics = await page.evaluate(() => {
      const nav = document.querySelector(".nav");
      const rect = nav.getBoundingClientRect();
      return {
        innerWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        navDisplay: getComputedStyle(nav).display,
        navPosition: getComputedStyle(nav).position,
        navLeft: rect.left,
        navRight: rect.right
      };
    });
    check(metrics.documentWidth <= width && metrics.bodyWidth <= width, `No horizontal page overflow at ${width}px (doc=${metrics.documentWidth}, body=${metrics.bodyWidth})`);
    if (width <= 620) {
      check(metrics.navDisplay !== "none" && metrics.navPosition === "fixed", `Mobile bottom navigation is visible and fixed at ${width}px`);
      check(metrics.navLeft >= 0 && metrics.navRight <= width, `Mobile navigation fits within ${width}px`);
    }
  }

  await page.setViewportSize({ width: 390, height: 844 });
  for (const id of ["main", "side", "settings", "home"]) {
    await page.locator(`.nav [data-go="${id}"]`).click();
    check(await page.locator(`#${id}`).evaluate(el => el.classList.contains("active")), `Navigation opens the ${id} view`);
  }

  await page.evaluate(() => window.scrollTo(0, 0));
  const headerGeometry = await page.evaluate(() => {
    const header = document.querySelector(".topbar").getBoundingClientRect();
    const nav = document.querySelector(".nav").getBoundingClientRect();
    const manager = document.querySelector("#managerJump").getBoundingClientRect();
    const activity = document.querySelector("#activityJump").getBoundingClientRect();
    const brand = document.querySelector(".brand").getBoundingClientRect();
    const actions = document.querySelector(".top-actions").getBoundingClientRect();
    const quick = document.querySelector("#quickNavJump").getBoundingClientRect();
    const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const quickHit = document.elementFromPoint(quick.left + quick.width / 2, quick.top + quick.height / 2);
    return {
      viewport: { innerHeight: window.innerHeight, clientHeight: document.documentElement.clientHeight, visualHeight: window.visualViewport?.height },
      header: { top: header.top, bottom: header.bottom },
      nav: { top: nav.top, bottom: nav.bottom, computedTop: getComputedStyle(document.querySelector(".nav")).top, computedBottom: getComputedStyle(document.querySelector(".nav")).bottom, position: getComputedStyle(document.querySelector(".nav")).position },
      manager: { top: manager.top, bottom: manager.bottom },
      activity: { top: activity.top, bottom: activity.bottom },
      brand: { left: brand.left, right: brand.right },
      actions: { left: actions.left, right: actions.right },
      quickNavRect: { left: quick.left, right: quick.right, top: quick.top, bottom: quick.bottom },
      quickNavHitTarget: quickHit?.id || quickHit?.closest("button")?.id || quickHit?.tagName, quickRect: {left: quick.left, right: quick.right, top: quick.top, bottom: quick.bottom}, quickHitOuter: quickHit?.outerHTML?.slice(0,180), buttonRects: [...document.querySelectorAll(".top-actions button")].map(b => ({id:b.id,left:b.getBoundingClientRect().left,right:b.getBoundingClientRect().right,top:b.getBoundingClientRect().top,bottom:b.getBoundingClientRect().bottom})),
      quickNavHitHtml: quickHit?.outerHTML?.slice(0,220),
      managerOverlapsNav: overlaps(manager, nav),
      activityOverlapsNav: overlaps(activity, nav),
      brandOverlapsActions: overlaps(brand, actions)
    };
  });
  check(!headerGeometry.managerOverlapsNav && !headerGeometry.activityOverlapsNav, "Header shortcuts do not overlap the mobile navigation bar: " + JSON.stringify(headerGeometry));
  check(!headerGeometry.brandOverlapsActions, "Mobile brand and action areas do not overlap: " + JSON.stringify(headerGeometry));
  check(headerGeometry.quickNavHitTarget === "quickNavJump", "Quick navigation button receives the actual mobile tap: " + JSON.stringify(headerGeometry));

  const heroGeometry = await page.evaluate(() => {
    const rect = selector => {
      const r = document.querySelector(selector).getBoundingClientRect();
      return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};
    };
    const overlaps = (a,b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const copy = rect(".hero-copy"), visual = rect(".hero .visual");
    const title = rect(".hero h1"), actions = rect(".hero-actions");
    const brand = rect(".brand"), headerActions = rect(".top-actions");
    return {
      copy, visual, title, actions, brand, headerActions,
      copyArtworkOverlap: overlaps(copy,visual),
      titleActionOverlap: overlaps(title,actions),
      headerOverlap: overlaps(brand,headerActions),
      floatingLabelsVisible: [...document.querySelectorAll(".hero .floatcard,.hero .orbit-node,.hero .visual-core-label")].some(el => getComputedStyle(el).display !== "none")
    };
  });
  check(!heroGeometry.copyArtworkOverlap, "Mobile hero text and artwork occupy separate vertical regions: " + JSON.stringify(heroGeometry));
  check(!heroGeometry.titleActionOverlap, "Mobile hero title and action buttons do not overlap: " + JSON.stringify(heroGeometry));
  check(!heroGeometry.headerOverlap, "Mobile brand and header controls have separate rows: " + JSON.stringify(heroGeometry));
  check(!heroGeometry.floatingLabelsVisible, "Decorative floating labels are hidden on narrow screens: " + JSON.stringify(heroGeometry));
  check(await page.locator(".hero .visual").evaluate(el => getComputedStyle(el).position === "relative"), "Mobile artwork participates in document flow instead of overlaying the hero copy");
  check(await page.locator("#addBtn").evaluate(el => getComputedStyle(el).fontSize === "0px"), "Mobile add-project control uses a compact icon without overflowing text");


  await page.locator("#managerJump").click();
  check(await page.locator("#manager").evaluate(el => el.classList.contains("active")), "Project manager opens");
  await page.locator("#activityJump").click();
  check(await page.locator("#activity").evaluate(el => el.classList.contains("active")), "Activity log opens");

  await page.locator("#quickNavJump").click();
  check(await page.locator("#quickNavModal").evaluate(el => el.classList.contains("show")), "Quick navigation dialog opens");
  await page.keyboard.press("Escape");
  check(!(await page.locator("#quickNavModal").evaluate(el => el.classList.contains("show"))), "Quick navigation dialog closes with Escape");

  await page.locator("#searchJump").click();
  check(await page.locator("#searchModal").evaluate(el => el.classList.contains("show")), "Global search dialog opens");
  await page.keyboard.press("Escape");
  check(!(await page.locator("#searchModal").evaluate(el => el.classList.contains("show"))), "Global search dialog closes with Escape");

  await page.locator("#notificationBtn").click();
  check(!(await page.locator("#notificationLayer").evaluate(el => el.hidden)), "Notification panel opens");
  await page.keyboard.press("Escape");
  check(await page.locator("#notificationLayer").evaluate(el => el.hidden), "Notification panel closes with Escape");

  await page.locator("#addBtn").click();
  check(await page.locator("#modal").evaluate(el => el.classList.contains("show")), "Add-project dialog opens");
  await page.keyboard.press("Escape");
  check(!(await page.locator("#modal").evaluate(el => el.classList.contains("show"))), "Add-project dialog closes with Escape");

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator("#managerJump").click();
  await page.locator("#plannerProject").selectOption({ index: 0 });
  await page.locator("#plannerTaskTitle").fill("CI browser test task");
  await page.locator("#plannerForm button[type=submit]").click();
  check((await page.locator("#plannerList").innerText()).includes("CI browser test task"), "Planner creates a task");
  check(await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-project-tasks-v1") || "[]").length) === 1, "Planner task is persisted locally");
  await page.locator("#plannerList [data-task-status]").first().selectOption("doing");
  check(await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-project-tasks-v1") || "[]")[0]?.status) === "doing", "Planner task status updates and persists");
  await page.locator("#plannerList [data-task-delete]").first().click();
  check(await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-project-tasks-v1") || "[]").length) === 0, "Planner task can be deleted");

  await page.locator("#addBtn").click();
  await page.locator("#pName").fill("Wael Hub Temporary QA Project");
  await page.locator("#pDesc").fill("Temporary project used only by the isolated browser test.");
  await page.locator("#pUrl").fill("");
  await page.locator("#pSourceUrl").fill("");
  await page.locator("#pCat").selectOption("tools");
  await page.locator("#saveProject").click();
  check((await page.locator("#sideItems").innerText()).includes("Wael Hub Temporary QA Project"), "Side project can be created");
  check(await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-side-v2") || "[]").length) === 1, "Side project is persisted locally");
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#sideItems [data-remove]").last().click();
  check(await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-side-v2") || "[]").length) === 0, "Side project can be deleted after confirmation");

  const createSideProject = async name => {
    await page.locator("#addBtn").click();
    await page.locator("#pName").fill(name);
    await page.locator("#pDesc").fill("Temporary stable-ID regression test project.");
    await page.locator("#pUrl").fill("");
    await page.locator("#pSourceUrl").fill("");
    await page.locator("#pCat").selectOption("tools");
    await page.locator("#saveProject").click();
  };
  await createSideProject("Stable Project A");
  await createSideProject("Stable Project B");
  const stableProjectBId = await page.locator("#sideItems .side-item").filter({ hasText: "Stable Project B" }).locator("[data-side-detail]").getAttribute("data-side-detail");
  check(Boolean(stableProjectBId), "Second custom project has a stable identifier");
  await page.locator("#managerJump").click();
  await page.locator("#plannerProject").selectOption({ label: "Stable Project B" });
  await page.locator("#plannerTaskTitle").fill("Stable project linked task");
  await page.locator("#plannerForm button[type=submit]").click();
  const linkedTaskBeforeReload = await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-project-tasks-v1") || "[]")[0]);
  check(linkedTaskBeforeReload?.projectId === stableProjectBId, "Task stores the selected custom project identifier");
  await page.reload({ waitUntil: "domcontentloaded" });
  const stableProjectBIdAfterReload = await page.locator("#sideItems .side-item").filter({ hasText: "Stable Project B" }).locator("[data-side-detail]").getAttribute("data-side-detail");
  const linkedTaskAfterReload = await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-project-tasks-v1") || "[]")[0]);
  check(stableProjectBIdAfterReload === stableProjectBId, "Custom project identifier survives a page reload");
  check(linkedTaskAfterReload?.projectId === stableProjectBIdAfterReload, "Project task remains linked after a page reload");
  await page.locator('.nav [data-go="side"]').click();
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#sideItems .side-item").filter({ hasText: "Stable Project A" }).locator("[data-remove]").click();
  await page.reload({ waitUntil: "domcontentloaded" });
  const stableProjectBIdAfterDelete = await page.locator("#sideItems .side-item").filter({ hasText: "Stable Project B" }).locator("[data-side-detail]").getAttribute("data-side-detail");
  const linkedTaskAfterDelete = await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-project-tasks-v1") || "[]")[0]);
  check(stableProjectBIdAfterDelete === stableProjectBId, "Deleting another project does not change the remaining project identifier");
  check(linkedTaskAfterDelete?.projectId === stableProjectBIdAfterDelete, "Task remains linked after deleting a different project");
  await page.locator("#managerJump").click();
  check((await page.locator("#plannerList").innerText()).includes("Stable project linked task"), "Linked task remains visible in the planner after project deletion");
  await page.locator("#plannerList [data-task-delete]").first().click();
  await page.locator('.nav [data-go="side"]').click();
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#sideItems .side-item").filter({ hasText: "Stable Project B" }).locator("[data-remove]").click();
  check(await page.evaluate(() => JSON.parse(localStorage.getItem("wael-hub-side-v2") || "[]").length) === 0, "Stable-ID regression fixtures are cleaned up");

  const projectDownloadPromise = page.waitForEvent("download");
  await page.locator("#exportBtn").click();
  const projectDownload = await projectDownloadPromise;
  check(projectDownload.suggestedFilename() === "wael-hub-backup.json", "Side-project backup exports with the expected filename");
  const projectBackup = JSON.parse(await readFile(await projectDownload.path(), "utf8"));
  check(projectBackup.version === 1 && Array.isArray(projectBackup.projects), "Side-project backup uses the expected versioned format");

  await page.locator('.nav [data-go="settings"]').click();
  const fullDownloadPromise = page.waitForEvent("download");
  await page.locator("#fullBackupExport").click();
  const fullDownload = await fullDownloadPromise;
  check(fullDownload.suggestedFilename().startsWith("wael-hub-full-backup-"), "Full backup exports with the expected filename");
  const backup = JSON.parse(await readFile(await fullDownload.path(), "utf8"));
  check(backup.app === "Wael Hub", "Full backup identifies the Wael Hub application");
  check(backup.version === 2, "Full backup uses schema version 2 (actual: " + backup.version + ")");
  const expectedBackupKeys = ["wael-hub-side-v2", "wael-hub-preferences-v1", "wael-hub-notification-log-v1", "wael-hub-notification-seen-v1", "wael-hub-manager-priorities-v1", "wael-hub-project-tasks-v1", "wael-hub-favorites-v1", "wael-hub-recent-projects-v1", "wael-hub-search-history-v1"];
  check(expectedBackupKeys.every(key => Object.prototype.hasOwnProperty.call(backup.data || {}, key)), "Full backup includes all 9 required local data keys (actual: " + Object.keys(backup.data || {}).join(", ") + ")");
  check(typeof backup.createdAt === "string" && !Number.isNaN(Date.parse(backup.createdAt)), "Full backup includes a valid creation timestamp");

  check(await page.locator("#project-planner").count() === 1, "Project planner navigation target exists");
  check(errors.length === 0, `No uncaught browser JavaScript errors (${errors.join("; ")})`);
  console.log(JSON.stringify({ result: "passed", checks }, null, 2));
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
