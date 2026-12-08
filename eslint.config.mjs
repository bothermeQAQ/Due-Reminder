import next from "eslint-config-next";

const config = [...next, { ignores: [".data/**", ".next/**", ".next-verify/**", "node_modules/**", "drizzle/**", "public/**", "coverage/**"] }];
export default config;
