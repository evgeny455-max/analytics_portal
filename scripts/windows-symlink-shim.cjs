"use strict";

/**
 * Windows-шим для сборки Next.js standalone / @opennextjs/cloudflare.
 *
 * Next.js создает symlink'и в .next/standalone, а на Windows без Developer
 * Mode это EPERM. Подменяем:
 *  - каталоги → junction или копия (не требует прав администратора);
 *  - файлы → копия.
 */

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");

const originalSymlinkSync = fs.symlinkSync.bind(fs);

function createLinkSync(target, linkPath) {
  const directory = path.dirname(linkPath);
  fs.mkdirSync(directory, { recursive: true });

  const absoluteTarget = path.isAbsolute(target) ? target : path.resolve(directory, target);

  let isDirectory = false;
  try {
    isDirectory = fs.statSync(absoluteTarget).isDirectory();
  } catch {
    isDirectory = false;
  }

  try {
    fs.rmSync(linkPath, { recursive: true, force: true });
  } catch {
    // ignore
  }

  if (isDirectory) {
    try {
      fs.cpSync(absoluteTarget, linkPath, { recursive: true, force: true, dereference: true });
    } catch {
      originalSymlinkSync(absoluteTarget, linkPath, "junction");
    }
  } else {
    fs.copyFileSync(absoluteTarget, linkPath);
  }
}

fs.symlinkSync = function symlinkSync(target, linkPath) {
  createLinkSync(target, linkPath);
};

fs.symlink = function symlink(target, linkPath, type, callback) {
  if (typeof type === "function") callback = type;
  try {
    createLinkSync(target, linkPath);
  } catch (error) {
    if (typeof callback === "function") {
      process.nextTick(() => callback(error));
      return;
    }
    throw error;
  }
  if (typeof callback === "function") process.nextTick(() => callback(null));
};

fsp.symlink = async function symlink(target, linkPath) {
  createLinkSync(target, linkPath);
};

if (process.env.DEBUG_VERCEL_SYMLINK_SHIM === "1") {
  console.error("[symlink-shim] активен");
}
