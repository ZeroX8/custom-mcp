import { z } from "zod";
import fs from "node:fs";
import crypto from "node:crypto";
import { resolveSafePath, ok, fail } from "./_lib.js";

const ALGOS = ["sha256", "sha1", "md5", "sha512"];

export default {
  name: "file_hash",
  description:
    "Compute a cryptographic hash (sha256 default, sha1, md5, sha512) of a file (streamed) or a text string. Provide exactly one of path or text.",
  inputSchema: z.object({
    path: z.string().optional().describe("File path to hash"),
    text: z.string().max(10_000_000).optional().describe("Text string to hash"),
    algorithm: z.enum(ALGOS).optional().describe("Hash algorithm (default sha256)"),
  }),
  handler: async ({ path: relPath, text, algorithm }) => {
    if ((relPath === undefined) === (text === undefined))
      return fail("Provide exactly one of path or text.");
    const algo = algorithm ?? "sha256";
    if (relPath !== undefined) {
      const abs = resolveSafePath(relPath);
      try {
        const st = await fs.promises.stat(abs);
        if (!st.isFile()) return fail(`${abs} is not a regular file.`);
      } catch (err) {
        return fail(`Error accessing ${relPath}: ${err.message}`);
      }
      return await new Promise((resolve) => {
        const hash = crypto.createHash(algo);
        const stream = fs.createReadStream(abs);
        stream.on("error", (err) => resolve(fail(`Error reading ${relPath}: ${err.message}`)));
        stream.on("data", (d) => hash.update(d));
        stream.on("end", () => resolve(ok(`${algo}  ${abs}\n${hash.digest("hex")}`)));
      });
    }
    const hex = crypto.createHash(algo).update(text, "utf8").digest("hex");
    return ok(`${algo}  (text, ${text.length} chars)\n${hex}`);
  },
};
