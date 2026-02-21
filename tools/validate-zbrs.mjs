#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const Ajv2020 = require("ajv/dist/2020.js");
const addFormats = require("ajv-formats");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

function readJson(filePath) {
  const raw = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  return JSON.parse(raw);
}

function fail(message, details = []) {
  console.error(`❌ ${message}`);
  for (const line of details) {
    console.error(`   - ${line}`);
  }
  process.exit(1);
}

const manifestSchemaPath = path.join(repoRoot, "schemas", "manifest.schema.json");
const bookSchemaPath = path.join(repoRoot, "schemas", "book.schema.json");
if (!fs.existsSync(manifestSchemaPath) || !fs.existsSync(bookSchemaPath)) {
  fail("Missing schema files in ./schemas");
}

const manifestSchema = readJson(manifestSchemaPath);
const bookSchema = readJson(bookSchemaPath);

const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: true });
addFormats(ajv);

const validateManifest = ajv.compile(manifestSchema);
const validateBook = ajv.compile(bookSchema);

const rootManifestPath = path.join(repoRoot, "manifest.json");
if (!fs.existsSync(rootManifestPath)) {
  fail("Root manifest.json not found");
}

const rootManifest = readJson(rootManifestPath);
if (!validateManifest(rootManifest)) {
  fail(
    "Root manifest failed schema validation",
    (validateManifest.errors || []).map((e) => `${e.instancePath || "/"}: ${e.message}`)
  );
}

if (rootManifest.repository?.type !== "parent") {
  fail("Root manifest.repository.type must be 'parent'");
}

const errors = [];
const translations = Array.isArray(rootManifest.translations)
  ? rootManifest.translations
  : [];

for (const tr of translations) {
  const trDir = path.join(repoRoot, tr.directory);
  const trManifestPath = path.join(trDir, "manifest.json");
  const booksDir = path.join(trDir, "books");

  if (!fs.existsSync(trDir)) {
    errors.push(`Translation directory missing: ${tr.directory}`);
    continue;
  }
  if (!fs.existsSync(trManifestPath)) {
    errors.push(`Translation manifest missing: ${tr.directory}/manifest.json`);
    continue;
  }
  if (!fs.existsSync(booksDir)) {
    errors.push(`Books directory missing: ${tr.directory}/books`);
    continue;
  }

  const trManifest = readJson(trManifestPath);
  if (!validateManifest(trManifest)) {
    errors.push(
      `Translation manifest schema invalid (${tr.id}): ${(validateManifest.errors || [])
        .map((e) => `${e.instancePath || "/"}: ${e.message}`)
        .join("; ")}`
    );
    continue;
  }

  if (trManifest.repository?.id !== tr.id) {
    errors.push(`Translation id mismatch: parent=${tr.id}, child=${trManifest.repository?.id}`);
  }

  if (tr.checksum !== trManifest.technical?.checksum) {
    errors.push(`Checksum mismatch for ${tr.id}: parent=${tr.checksum}, child=${trManifest.technical?.checksum}`);
  }

  if (Number(tr.size_bytes) !== Number(trManifest.technical?.size_bytes)) {
    errors.push(`Size mismatch for ${tr.id}: parent=${tr.size_bytes}, child=${trManifest.technical?.size_bytes}`);
  }

  const bookFiles = fs
    .readdirSync(booksDir)
    .filter((name) => name.toLowerCase().endsWith(".json"))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));

  if (bookFiles.length === 0) {
    errors.push(`No books found in ${tr.directory}/books`);
    continue;
  }

  let versesCount = 0;
  for (const fileName of bookFiles) {
    const bookPath = path.join(booksDir, fileName);
    const bookJson = readJson(bookPath);

    if (!validateBook(bookJson)) {
      errors.push(
        `Book schema invalid (${tr.id}/${fileName}): ${(validateBook.errors || [])
          .map((e) => `${e.instancePath || "/"}: ${e.message}`)
          .join("; ")}`
      );
      continue;
    }

    let counted = 0;
    for (const chapter of bookJson.chapters) {
      for (const verse of chapter.verses) {
        counted += 1;
        if (!String(verse.text || "").trim()) {
          errors.push(`Empty verse text in ${tr.id}/${fileName} ${chapter.number}:${verse.number}`);
        }
      }
    }

    if (bookJson.book.verses_count !== counted) {
      errors.push(
        `verses_count mismatch in ${tr.id}/${fileName}: declared=${bookJson.book.verses_count}, actual=${counted}`
      );
    }

    versesCount += counted;
  }

  if (trManifest.content?.books_count !== bookFiles.length) {
    errors.push(
      `books_count mismatch for ${tr.id}: declared=${trManifest.content?.books_count}, files=${bookFiles.length}`
    );
  }

  if (versesCount <= 0) {
    errors.push(`No verses counted for ${tr.id}`);
  }
}

if (errors.length > 0) {
  fail("Repository validation failed", errors);
}

console.log(`✅ Validation passed for ${translations.length} translation(s).`);
