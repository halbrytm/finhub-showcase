// Opt-in SE2 production-server clock. Never imported by application code or the normal e2e run.
const value = process.env.FINHUB_SE2_SCREEN_NOW;
if (!value || !Number.isFinite(Date.parse(value))) throw new Error('SE2 server clock requires an ISO instant');
const instant = Date.parse(value);
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...args) { if (args.length === 0) super(instant); else super(...args); }
  static parse(value) { return RealDate.parse(value); }
  static UTC(...args) { return RealDate.UTC(...args); }
  static now() { return instant; }
};
