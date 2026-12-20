const { createAccountDeletionHandler } = require("../../../../lib/ebayAccountDeletion");

export const config = { api: { bodyParser: false } };

export default createAccountDeletionHandler();
