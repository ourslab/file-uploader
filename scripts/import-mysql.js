#!/usr/bin/env node
// Copy the data of the PHP version (MySQL database FileUploader) into the SQLite
// database of this version. Run once, with the server stopped:
//
//   npm run import-mysql -- [--host localhost] [--user webserver] [--password password]
//                           [--database FileUploader] [--force]
//
// Ids are kept, so the uploaded files (files/<tag>/<code>/...) need no change: set
// storage_dir in config.json to the folder that holds files/ (by default the
// file-uploader folder of this repository, where the PHP version kept them).
// --force replaces data already in the SQLite database.
"use strict";
let mysql;
try {
  mysql = require("mysql2/promise");
} catch (e) {
  console.error("mysql2 is not installed: npm install mysql2");
  process.exit(1);
}
const { db } = require("../server/db");

const TABLES = ["Users", "UserTokens", "IP", "Birthday", "Backgrounds", "Links", "SentFiles", "ServerConfig", "SlackUsers", "SlackArchivedData", "ArchivedData"];

function arg(name, def) {
  let i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : def;
}
const force = process.argv.includes("--force");

(async () => {
  let conn = await mysql.createConnection({
    host: arg("host", "localhost"),
    port: parseInt(arg("port", "3306"), 10),
    user: arg("user", "webserver"),
    password: arg("password", "password"),
    database: arg("database", "FileUploader"),
    charset: "utf8mb4",
    dateStrings: true,
  });
  if (!force && db.prepare("SELECT COUNT(*) n FROM SentFiles").get().n > 0) {
    console.error("The SQLite database already has files. Use --force to replace its data.");
    process.exit(1);
  }
  let [have] = await conn.query("SHOW TABLES");
  have = new Set(have.map(r => Object.values(r)[0]));
  for (let table of TABLES) {
    if (!have.has(table)) {
      console.log(`${table}: not in MySQL, skipped`);
      continue;
    }
    let [rows] = await conn.query(`SELECT * FROM \`${table}\``);
    let cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
    let use = rows.length ? Object.keys(rows[0]).filter(k => cols.includes(k)) : [];
    db.transaction(() => {
      if (table == "ServerConfig") {
        // Settings of the Node version that MySQL does not have keep their defaults.
        let up = db.prepare("INSERT INTO ServerConfig (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value");
        for (let r of rows) up.run(r.name, r.value === null ? null : String(r.value));
        return;
      }
      db.prepare(`DELETE FROM ${table}`).run();
      if (!use.length) return;
      let ins = db.prepare(`INSERT INTO ${table} (${use.join(", ")}) VALUES (${use.map(() => "?").join(", ")})`);
      for (let r of rows) {
        ins.run(use.map(k => (r[k] instanceof Buffer ? r[k].toString("utf8") : r[k])));
      }
    })();
    console.log(`${table}: ${rows.length} rows`);
  }
  await conn.end();
  console.log("\nDone. Check the settings that came along (https_only, domain_only, domain_name, ip_only)");
  console.log("on the admin page, or with: npm run admin -- get");
  db.close();
})().catch(e => {
  console.error(e.message);
  process.exit(1);
});
