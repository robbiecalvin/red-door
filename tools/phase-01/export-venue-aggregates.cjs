const fs = require("node:fs");

const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error("Provide a venue JSON copy and a new output path.");
const state = JSON.parse(fs.readFileSync(input, "utf8"));
if (state.version !== 1 || !Array.isArray(state.spots)) throw new Error("Unrecognized venue snapshot.");
const { checkIns, actions, ...venue } = state;
const exported = {
  ...venue,
  spots: state.spots.map(spot => ({ ...spot, checkInCount: 0 })),
  checkIns: [],
  actions: []
};
fs.writeFileSync(output, JSON.stringify(exported), { flag: "wx", mode: 0o600 });
