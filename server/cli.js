#!/usr/bin/env node
// Command line administration (works while the server runs, and when you are locked out
// of the admin page). Run from the repository root:
//
//   npm run admin -- list-users
//   npm run admin -- create-user <name> <email> [password] [--admin]
//   npm run admin -- set-email <name> <email>
//   npm run admin -- set-password <name> [password]     (random when omitted)
//   npm run admin -- make-admin <name> | remove-admin <name>
//   npm run admin -- get [setting]
//   npm run admin -- set <setting> <value>               (e.g. set auth_mode ip)
"use strict";
const crypto = require("crypto");
const { db, setting, set_setting, SETTINGS } = require("./db");
const auth = require("./auth");
const accounts = require("./accounts");
const { safe_str, unsafe_str } = require("./util");

function usage() {
  console.log(`usage: node server/cli.js <command>
  list-users
  create-user <name> <email> [password] [--admin]
  set-email <name> <email>
  set-password <name> [password]
  make-admin <name>
  remove-admin <name>
  get [setting]
  set <setting> <value>`);
  process.exit(1);
}
function find(name) {
  let u = auth.user_by_name(safe_str(name));
  if (!u) {
    console.error(`No user named ${name}.`);
    process.exit(1);
  }
  return u;
}
let [cmd, ...args] = process.argv.slice(2);
let flags = args.filter(a => a.startsWith("--"));
args = args.filter(a => !a.startsWith("--"));

switch (cmd) {
  case "list-users":
    for (let u of db.prepare("SELECT * FROM Users ORDER BY name").all()) {
      console.log(`${String(u.id).padStart(4)}  ${unsafe_str(u.name).padEnd(24)} ${u.is_admin ? "admin " : "      "}${u.password_hash ? "password" : "-"}${u.startup_admin ? "  (startup admin)" : ""}`);
    }
    break;
  case "create-user": {
    if (args.length < 2) usage();
    try {
      let u = accounts.create_user({ name: args[0], email: args[1], password: args[2] || "", is_admin: flags.includes("--admin") });
      console.log(`Created ${unsafe_str(u.name)} <${u.email}>${u.password_hash ? "" : " without a password (send a reset mail from the admin page)"}.`);
    } catch (e) {
      console.error(e.message);
      process.exit(1);
    }
    break;
  }
  case "set-email": {
    if (args.length < 2) usage();
    let u = find(args[0]);
    try {
      console.log(`${unsafe_str(u.name)}: ${accounts.set_email(u.id, args[1])}`);
    } catch (e) {
      console.error(e.message);
      process.exit(1);
    }
    break;
  }
  case "set-password": {
    if (!args[0]) usage();
    let u = find(args[0]);
    let pw = args[1] || crypto.randomBytes(9).toString("base64url");
    db.prepare("UPDATE Users SET password_hash = ? WHERE id = ?").run(auth.hash_password(pw), u.id);
    db.prepare("UPDATE UserTokens SET authenticated = 0 WHERE user_id = ?").run(u.id);
    console.log(`Password of ${unsafe_str(u.name)}: ${args[1] ? "(as given)" : pw}`);
    break;
  }
  case "make-admin":
  case "remove-admin": {
    if (!args[0]) usage();
    let u = find(args[0]);
    db.prepare("UPDATE Users SET is_admin = ? WHERE id = ?").run(cmd == "make-admin" ? 1 : 0, u.id);
    console.log(`${unsafe_str(u.name)}: ${cmd == "make-admin" ? "administrator" : "not an administrator"}${cmd == "make-admin" && !u.password_hash ? " (set a password too: set-password)" : ""}`);
    break;
  }
  case "get":
    if (args[0]) {
      console.log(setting(args[0]));
    } else {
      for (let r of db.prepare("SELECT name, value FROM ServerConfig ORDER BY id").all()) {
        console.log(`${r.name.padEnd(28)} ${r.value}`);
      }
    }
    break;
  case "set":
    if (args.length < 2) usage();
    if (SETTINGS[args[0]] && SETTINGS[args[0]][2].startsWith("select:") && !SETTINGS[args[0]][2].slice(7).split(",").includes(args[1])) {
      console.error(`${args[0]} must be one of: ${SETTINGS[args[0]][2].slice(7)}`);
      process.exit(1);
    }
    set_setting(args[0], args[1]);
    console.log(`${args[0]} = ${args[1]}`);
    break;
  default:
    usage();
}
db.close();
