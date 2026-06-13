import { log } from "./logger.js";

export const outputSpecs = process.env.ANSIBLE_OUTPUT_SPECS === "true";

if (outputSpecs) {
  log.info("output_specs feature gate enabled");
}
