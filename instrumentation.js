exports.register = async function register() {
  if (process.env.NEXT_RUNTIME === "edge") return;
  const loadAtRuntime = eval("require");
  const selfCheck = loadAtRuntime("./lib/empireContractSelfCheck.js");
  selfCheck.checkEmpireContractExamples();
};
