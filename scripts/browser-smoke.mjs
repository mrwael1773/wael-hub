import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { chromium, webkit } from "playwright";
const root = resolve(".");
const server = createServer(async (req,res) => {
  try {
    const path = decodeURIComponent(new URL(req.url,"http://localhost").pathname);
    const file = resolve(root, "." + (path === "/" ? "/index.html" : path));
    if (!file.startsWith(root)) throw new Error("Invalid path");
    const body = await readFile(file);
    res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store"});
    res.end(body);
  } catch { res.writeHead(404); res.end("Not found"); }
});
await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve)});
const browser = await (process.env.BROWSER==="webkit"?webkit:chromium).launch({headless:true});
const failures=[];
try {
 const page=await browser.newPage({viewport:{width:390,height:844}});
 page.on("pageerror",e=>failures.push(e.message));
 for (const path of ["/","/projects.html","/tools.html","/workspace.html"]) {
   const response=await page.goto("http://127.0.0.1:"+server.address().port+path);
   if(!response?.ok()) throw new Error(path+" failed to load");
   if(!(await page.title()).includes("Wael Hub")) throw new Error(path+" missing title");
   const metrics=await page.evaluate(()=>({width:document.documentElement.scrollWidth,viewport:innerWidth,links:[...document.querySelectorAll("a")].length,heading:!!document.querySelector("h1")}));
   if(metrics.width>metrics.viewport) throw new Error(path+" horizontal overflow: "+JSON.stringify(metrics));
   if(!metrics.heading||metrics.links<2) throw new Error(path+" missing navigation/content");
 }
 for(const width of [320,360,390,430,768,1280]){
   await page.setViewportSize({width,height:844});
   for(const path of ["/","/projects.html","/tools.html"]){
     await page.goto("http://127.0.0.1:"+server.address().port+path);
     const dims=await page.evaluate(()=>({w:document.documentElement.scrollWidth,v:innerWidth}));
     if(dims.w>dims.v) throw new Error(path+" overflows at "+width+"px");
   }
 }
 if(failures.length) throw new Error("Page errors: "+failures.join("; "));
 console.log("Multi-page responsive smoke tests passed.");
} finally {await browser.close();server.close();}
