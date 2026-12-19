import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { MAX_IMAGE_BYTES } from "./image-storage";
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),"mana-notes-blog-"));
process.env.MANA_DASHBOARD_ROOT=process.cwd();process.env.MANA_DB_PATH=path.join(tmp,"test.db");
process.env.MANA_BLOG_URL="https://blog.test";process.env.MANA_PUBLISH_TOKEN="test-only-token";
const blog=await import("./notes-blog");
const dir=path.join(tmp,"Notes"), uploads=path.join(tmp,"uploads");await fs.mkdir(dir);await fs.mkdir(uploads);
const posts=new Map<string,any>([
  ["one",{id:"11111111",slug:"one",title:"One",content:'<p>Original <strong>article</strong>.</p>',featuredImage:"https://cdn.test/existing.webp",categories:'["Work"]',published:true,post_type:"article"}],
  ["two",{id:"22222222",slug:"two",title:"Two",content:"<p>A draft.</p>",categories:["Work","Faith"],published:false,post_type:"link",source_url:"https://example.com/original"}],
]);
const writes:any[]=[];let failNext=false, discardNext=false, warmups=0, rejectImage=false, failStorage=false, storageFetches=0, imageUploads=0;
blog.setBlogFetch(async(input,init)=>{
  const url=new URL(String(input));
  if (url.hostname.endsWith(".convex.cloud")) { storageFetches++; if (failStorage) return new Response("down",{status:503}); return new Response(new Uint8Array(await sharp({create:{width:8,height:8,channels:3,background:"#c33"}}).webp().toBuffer()),{headers:{"content-type":"image/webp"}}); }
  assert.equal(url.origin,"https://blog.test");
  const method=init?.method||"GET";
  if (url.pathname.startsWith("/posts/")) { assert.equal(new Headers(init?.headers).has("Authorization"), false); warmups++; return new Response("article", {headers:{"x-vercel-cache": warmups % 2 ? "STALE" : "HIT"}}); }
  if(url.pathname==="/api/publish/image") {
    assert.equal(new Headers(init?.headers).get("content-type"), "image/webp");
    const imageBytes=Buffer.from(init?.body as Uint8Array);
    assert.equal((await sharp(imageBytes).metadata()).format, "webp");
    assert.ok(imageBytes.length <= MAX_IMAGE_BYTES);
    imageUploads++;
    if (rejectImage) return Response.json({error:"The object exceeded the maximum allowed size",maxBytes:409600},{status:413});
    return Response.json({url:"https://cdn.test/image.webp"},{status:201});
  }
  if(method==="GET"&&url.pathname==="/api/publish")return Response.json({posts:[...posts.values()]});
  const key=decodeURIComponent(url.pathname.split("/").pop()!);
  const slug=posts.has(key)?key:[...posts.values()].find(p=>p.id===key)?.slug??key;
  if(method==="GET")return posts.has(slug)?Response.json({post:posts.get(slug)}):Response.json({error:"Not found"},{status:404});
  if(method==="DELETE"){
    const p=posts.get(slug);if(!p)return Response.json({error:"Not found"},{status:404});
    if(url.searchParams.has("permanent"))posts.delete(slug);else p.published=false;
    return Response.json({published:false});
  }
  const body=JSON.parse(String(init?.body));writes.push(body);
  if(discardNext){discardNext=false;return Response.json({id:posts.get(body.slug)?.id,slug:body.slug,published:body.published});}
  const p={...posts.get(body.slug),...body,id:posts.get(body.slug)?.id||`id-${writes.length}`,content:body.html};posts.set(p.slug,p);
  if(failNext){failNext=false;throw new Error("Lost response after successful publish");}
  return Response.json({id:p.id,slug:p.slug,url:`https://blog.test/posts/${p.slug}`,published:p.published});
});
try{
  // The About note publishes as the site's About post, never as an article, and can't be deleted.
  await fs.writeFile(path.join(dir,blog.ABOUT_NOTE),"# About Alex Morgan\n\n*Automation engineer.*\n\nI build automations.\n");
  assert.equal(blog.isAboutNote("owner",blog.ABOUT_NOTE),true);
  const about=await blog.publishNote("owner",dir,uploads,blog.ABOUT_NOTE);
  assert.equal(writes.at(-1).post_type,"about"); assert.equal(writes.at(-1).slug,"about");
  assert.equal(about.kind,"about");
  await assert.rejects(blog.deleteBlogArticle("owner",blog.ABOUT_NOTE),/About page/);
  posts.delete("about"); await fs.unlink(path.join(dir,blog.ABOUT_NOTE));
  const formatted = '<p style="text-align:center"><u>Caption</u></p><h2 style="text-align:right">Heading</h2><img src="https://cdn.test/a.webp" width="441" data-align="right"><p><span style="color:rgb(47,158,68)">Green</span> <mark style="background-color:rgb(255,224,184)">Highlight</mark></p><ul><li><input type="checkbox" checked disabled>Done</li><li><input type="checkbox" disabled>Next</li></ul>';
  const cleaned = blog.cleanArticle(formatted);
  assert.ok(cleaned.includes('text-align:center')); assert.ok(cleaned.includes('data-align="right"'));
  assert.ok(cleaned.includes('background-color:rgb(255,224,184)'));
  const pulled = blog.articleMarkdown("Formatting", formatted);
  assert.ok(pulled.includes('text-align:center')); assert.ok(pulled.includes('data-align="right"'));
  assert.ok(pulled.includes('- [x] Done')); assert.ok(pulled.includes('- [ ] Next'));
  await fs.writeFile(path.join(dir,"format.md"),pulled);
  await blog.publishNote("owner",dir,uploads,"format.md");
  assert.ok(writes.at(-1).html.includes('text-align:center'));
  assert.match(writes.at(-1).html, /<input[^>]*checked/);
  assert.deepEqual(blog.tagsOf('["Work", "work", "Faith"]'),["Work","Faith"]);
  assert.equal((await blog.syncBlog("owner",dir,uploads)).imported,2);
  const one=(await fs.readdir(dir)).find(n=>n.startsWith("blog-one"))!;
  assert.equal(blog.noteBlog("owner",one,await fs.readFile(path.join(dir,one),"utf8"))?.featuredImage,"https://cdn.test/existing.webp");
  const two=(await fs.readdir(dir)).find(n=>n.startsWith("blog-two"))!;
  let md=await fs.readFile(path.join(dir,one),"utf8");assert.ok(md.startsWith("# One\n"));
  assert.equal(blog.noteBlog("owner",one,md)?.published,true);assert.equal(blog.noteBlog("other",one,md),null);
  await fs.writeFile(path.join(dir,one),md+"\nLocal work\n");posts.get("one").content="<p>Remote work.</p>";
  // Mana wins: a site-side difference never flags a conflict or touches local edits.
  assert.equal((await blog.syncBlog("owner",dir,uploads)).conflicts,0);assert.ok((await fs.readFile(path.join(dir,one),"utf8")).includes("Local work"));
  assert.equal(blog.noteBlog("owner",one,await fs.readFile(path.join(dir,one),"utf8"))?.conflict,false);
  await blog.pullBlogArticle("owner",dir,uploads,one);assert.ok((await fs.readdir(dir)).some(n=>n.startsWith("local-copy-")));
  md=await fs.readFile(path.join(dir,one),"utf8");assert.ok(md.includes("Remote work"));
  const renamed="new-title.md";await fs.rename(path.join(dir,one),path.join(dir,renamed));blog.moveNoteBlog("owner",one,renamed);
  await fs.writeFile(path.join(dir,renamed),md.replace("# One","# A new title"));
  await blog.publishNote("owner",dir,uploads,renamed);assert.equal(writes.at(-1).slug,"one");assert.equal(writes.at(-1).title,"A new title");assert.equal(writes.at(-1).html,"<p>Remote work.</p>");
  assert.equal(writes.at(-1).featuredImage,"https://cdn.test/existing.webp");
  const tags=await blog.renameBlogTag("owner",dir,"Work","Craft");assert.equal(tags.failed,0);assert.equal(posts.get("two").published,false);assert.equal(posts.get("two").post_type,"link");assert.equal(posts.get("two").source_url,"https://example.com/original");
  await fs.writeFile(path.join(dir,"fresh.md"),"# Fresh\n\nHello\n");failNext=true;
  await assert.rejects(blog.publishNote("owner",dir,uploads,"fresh.md"),/Lost response/);const reserved=writes.at(-1).slug;
  await blog.publishNote("owner",dir,uploads,"fresh.md");assert.equal(writes.at(-1).slug,reserved);
  await blog.publishNote("owner",dir,uploads,"fresh.md",false,false);assert.equal(writes.at(-1).published,false);
  const image="11111111-1111-1111-1111-111111111111.webp";await fs.writeFile(path.join(uploads,image),await sharp({create:{width:100,height:100,channels:3,background:"blue"}}).png().toBuffer());
  await fs.writeFile(path.join(dir,"image.md"),`# Picture\n\n![Art](/api/uploads/${image})\n\n<script>alert(1)</script>`);
  await blog.publishNote("owner",dir,uploads,"image.md");assert.ok(writes.at(-1).html.includes("https://cdn.test/image.webp"));assert.ok(!writes.at(-1).html.includes("/api/uploads"));assert.ok(!writes.at(-1).html.includes("<script"));
  const imageMd=await fs.readFile(path.join(dir,"image.md"),"utf8");
  const cover=await blog.setNoteFeaturedImage("owner",dir,"image.md",`/api/uploads/${image}`);assert.equal(cover.dirty,true);
  await blog.publishNote("owner",dir,uploads,"image.md");assert.equal(writes.at(-1).featuredImage,"https://cdn.test/image.webp");assert.equal(await fs.readFile(path.join(dir,"image.md"),"utf8"),imageMd);assert.equal(blog.noteBlog("owner","image.md",imageMd)?.dirty,false);
  await blog.setNoteFeaturedImage("owner",dir,"fresh.md",`/api/uploads/${image}`);
  await blog.publishNote("owner",dir,uploads,"fresh.md");assert.equal(writes.at(-1).featuredImage,"https://cdn.test/image.webp");assert.ok(!writes.at(-1).html.includes("<img"));
  const freshSlug=writes.at(-1).slug;posts.get(freshSlug).featuredImage="https://cdn.test/external.webp";
  await blog.publishNote("owner",dir,uploads,"fresh.md");assert.equal(writes.at(-1).featuredImage,"https://cdn.test/image.webp");
  posts.get(freshSlug).featuredImage="https://cdn.test/external.webp";await blog.pullBlogArticle("owner",dir,uploads,"fresh.md");assert.equal(blog.noteBlog("owner","fresh.md",await fs.readFile(path.join(dir,"fresh.md"),"utf8"))?.featuredImage,"https://cdn.test/external.webp");
  await fs.writeFile(path.join(dir,"fresh.md"),"# Fresh\n\nNew body\n");discardNext=true;
  await assert.rejects(blog.publishNote("owner",dir,uploads,"fresh.md"),/did not return/);assert.equal(blog.noteBlog("owner","fresh.md","# Fresh\n\nNew body\n")?.dirty,true);
  await assert.rejects(blog.setNoteFeaturedImage("owner",dir,"fresh.md","javascript:alert(1)"),/HTTPS/);assert.ok(warmups>0);
  await blog.unpublishNote("owner",dir,renamed);assert.equal(posts.get("one").published,false);
  await blog.deleteBlogArticle("owner",renamed);assert.equal(posts.has("one"),false);
  posts.get("two").content="<p>Changed externally.</p>";assert.equal((await blog.syncBlog("owner",dir,uploads,two)).conflicts,0);
  // Pictures moved to new addresses on the site (Supabase to Convex) with local edits open: not a conflict.
  posts.get("two").content='<p>Pictured.</p><img src="https://cdn.test/old-home.webp" alt="x">';
  await blog.pullBlogArticle("owner",dir,uploads,two);
  await fs.writeFile(path.join(dir,two),(await fs.readFile(path.join(dir,two),"utf8"))+"\nLocal edit\n");
  posts.get("two").content='<p>Pictured.</p><img src="https://cdn.test/new-home.webp" alt="x">';
  assert.equal((await blog.syncBlog("owner",dir,uploads,two)).conflicts,0);
  assert.equal(blog.noteBlog("owner",two,await fs.readFile(path.join(dir,two),"utf8"))?.conflict,false);
  posts.get("two").content='<p>Pictured, then edited.</p><img src="https://cdn.test/new-home.webp" alt="x">';
  assert.equal((await blog.syncBlog("owner",dir,uploads,two)).conflicts,0);assert.ok((await fs.readFile(path.join(dir,two),"utf8")).includes("Local edit"));
  // A cover moved by the site (Supabase to Convex) while edits wait here: the note follows the new address.
  posts.get("two").featuredImage="https://cdn.test/moved-cover.webp";await blog.syncBlog("owner",dir,uploads,two);
  assert.equal(blog.noteBlog("owner",two,await fs.readFile(path.join(dir,two),"utf8"))?.featuredImage,"https://cdn.test/moved-cover.webp");
  const legacy="22222222-2222-2222-2222-222222222222.jpg";
  await fs.writeFile(path.join(uploads,legacy),await sharp({create:{width:200,height:200,channels:3,background:"red"}}).jpeg().toBuffer());
  const failureNote=`# Upload failure\n\n![Mosque courtyard](/api/uploads/${legacy})\n`;
  await fs.writeFile(path.join(dir,"failed-image.md"),failureNote);
  rejectImage=true;
  await assert.rejects(blog.publishNote("owner",dir,uploads,"failed-image.md"), /Mosque courtyard.*WebP.*384 KB.*400 KB.*note is saved/);
  assert.equal(await fs.readFile(path.join(dir,"failed-image.md"),"utf8"),failureNote);
  rejectImage=false;
  await blog.publishNote("owner",dir,uploads,"failed-image.md");
  await fs.writeFile(path.join(dir,"mosques.md"),"# Mosques\n\nIntro\n");
  await blog.publishNote("owner",dir,uploads,"mosques.md");
  const oldSlug=writes.at(-1).slug, moved=posts.get(oldSlug);posts.delete(oldSlug);moved.slug="my-favorite-mosques";posts.set(moved.slug,moved);
  await fs.writeFile(path.join(dir,"mosques.md"),"# Mosques\n\nA new intro\n");
  await blog.publishNote("owner",dir,uploads,"mosques.md");
  assert.equal(writes.at(-1).id,moved.id);assert.equal(writes.at(-1).slug,"my-favorite-mosques");assert.equal(posts.has(oldSlug),false);
  assert.equal(blog.noteBlog("owner","mosques.md",await fs.readFile(path.join(dir,"mosques.md"),"utf8"))?.slug,"my-favorite-mosques");
  posts.delete(moved.slug);moved.slug="mosques-of-istanbul";posts.set(moved.slug,moved);
  await blog.syncBlog("owner",dir,uploads);
  assert.equal(blog.noteBlog("owner","mosques.md",await fs.readFile(path.join(dir,"mosques.md"),"utf8"))?.url,"https://blog.test/posts/mosques-of-istanbul");
  assert.equal(blog.noteBlog("owner","mosques.md",await fs.readFile(path.join(dir,"mosques.md"),"utf8"))?.slug,"mosques-of-istanbul");
  // Pictures of a pulled article are kept in Mana's uploads, also for notes linked before that existed.
  const stored="https://demo-1.convex.cloud/api/storage/0a1b2c3d-1111-2222-3333-444455556666";
  posts.set("three",{id:"33333333",slug:"three",title:"Three",content:`<p>Look.</p><img src="${stored}" alt="Mosque">`,categories:[],published:true,post_type:"article"});
  failStorage=true;await blog.syncBlog("owner",dir,uploads);
  const three=(await fs.readdir(dir)).find(n=>n.startsWith("blog-three"))!;
  assert.ok((await fs.readFile(path.join(dir,three),"utf8")).includes(stored));
  failStorage=false;await blog.syncBlog("owner",dir,uploads);
  const localThree=await fs.readFile(path.join(dir,three),"utf8");
  const file=localThree.match(/\/api\/uploads\/([a-f0-9-]{36}\.webp)/)?.[1];
  assert.ok(file&&!localThree.includes(stored));await fs.access(path.join(uploads,file));
  assert.equal(blog.noteBlog("owner",three,localThree)?.dirty,false);
  const fetched=storageFetches;await blog.syncBlog("owner",dir,uploads);assert.equal(storageFetches,fetched);
  const uploadsBefore=imageUploads;await fs.writeFile(path.join(dir,three),localThree+"\nMore.\n");
  await blog.publishNote("owner",dir,uploads,three);
  assert.equal(imageUploads,uploadsBefore);assert.ok(writes.at(-1).html.includes(stored));
  console.log("PASS: pulled article pictures are kept in Mana, retried after a failed fetch, and reused on publish.");
  console.log("PASS: blog-side slug renames: publish by id updates the same post, sync adopts the new slug.");
  console.log("PASS: import, isolation, stable URLs, conflicts/backups, tags, draft/link preservation, retries, public images, separate covers, cover conflicts, verified writes, cache warming, unpublish/delete. All blog requests mocked.");
}finally{await fs.rm(tmp,{recursive:true,force:true});}
