exports.register = async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Resolve from the project root: a relative path would resolve inside .next's compiled chunks.
    const loadAtRuntime = eval("require");
    const selfCheck = loadAtRuntime(`${process.cwd()}/lib/empireContractSelfCheck.js`);
    selfCheck.checkEmpireContractExamples();
  }
};
