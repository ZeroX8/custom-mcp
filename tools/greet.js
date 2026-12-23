import { z } from "zod";
import { ok } from "./_lib.js";

export default {
  name: "greet",
  description: "Greet a person by name",
  inputSchema: z.object({ name: z.string().describe("The name of the person to greet") }),
  handler: async ({ name }) => ok(`Hello, ${name}!`),
};
