/**
 * Decisions, the code they were made on, and a later change that either breaks them or does not.
 *
 * "tune":     used while improving prompts and checks.
 * "held-out": never used for that, so its score shows how DevRecall does on something new. If you
 *             change DevRecall because of a held-out result, move that case to "tune" and add another.
 * "changed-value": only a number or a text changes, in the method, in a constant or in a query.
 *             Used while improving, and scored apart.
 */
const java = (name, body, extra = "") => ({ [name + ".java"]: `package demo;\n\n${extra}public class ${name} {\n${body}\n}\n` });
const record = (name, fields) => ({ [name + ".java"]: `package demo;\n\npublic record ${name}(${fields}) {}\n` });
const enumeration = (name, values) => ({ [name + ".java"]: `package demo;\n\npublic enum ${name} { ${values} }\n` });

const price = java("PriceCalculator", `    public double total(double price, double discount, double taxRate) {
        return (price - discount) * taxRate;
    }`);
const loan = java("LoanEligibility", `    public boolean qualifies(Applicant applicant) {
        return applicant.isEmployed() && !applicant.hasDefaulted();
    }`);
const shipping = { ...enumeration("OrderStatus", "NEW, PAID, SHIPPED, CANCELLED"), ...java("ShippingService", `    private final Carrier carrier;

    public void ship(Order order) {
        if (order.getStatus() != OrderStatus.PAID) {
            throw new IllegalStateException("not paid");
        }
        carrier.dispatch(order);
        order.setStatus(OrderStatus.SHIPPED);
    }`) };
const withdrawal = { ...java("WithdrawalService", `    private final DailyLimitPolicy dailyLimitPolicy;
    private final Ledger ledger;

    public void withdraw(Account account, double amount) {
        dailyLimitPolicy.verify(account, amount);
        ledger.debit(account, amount);
    }`), ...java("DailyLimitPolicy", `    private static final double DAILY_LIMIT = 500;

    public void verify(Account account, double amount) {
        if (account.getWithdrawnToday() + amount > DAILY_LIMIT) {
            throw new LimitExceededException();
        }
    }`), ...java("Ledger", `    private final Entries entries;

    public void debit(Account account, double amount) {
        entries.append(account, amount);
    }`) };
const paging = {
    ...java("ReportQuery", `    private final TableClient client;

    public ReportPage findReports(String table, int limit, PageKey startKey) {
        ScanResponse response = client.scan(table, limit, startKey);
        List<ReportView> reports = new ArrayList<>();
        for (Item item : response.items()) {
            reports.add(new ReportView(item.newReport(), item.points(), item.actionTypes(), item.awardId()));
        }
        return new ReportPage(reports, response.lastEvaluatedKey());
    }`, "import java.util.ArrayList;\nimport java.util.List;\n\n"),
    ...java("ReportHandler", `    private static final int MIN_LIMIT = 1;
    private static final int MAX_LIMIT = 100;
    private final ReportQuery query;
    private final TokenCodec codec;
    private final String table;

    public Response handle(Request request) {
        int limit = request.getLimit();
        if (limit < MIN_LIMIT || limit > MAX_LIMIT) {
            return Response.badRequest();
        }
        PageKey startKey = codec.decode(request.getNextToken());
        ReportPage page = query.findReports(table, limit, startKey);
        return Response.ok(page.reports(), codec.encode(page.nextKey()));
    }`),
    ...java("TokenCodec", `    public PageKey decode(String token) {
        if (token == null) {
            return null;
        }
        PageKey key = Json.parse(Base64.decode(token));
        if (key == null) {
            throw new InvalidTokenException();
        }
        return key;
    }

    public String encode(PageKey key) {
        if (key == null) {
            return null;
        }
        return Base64.encode(Json.write(key));
    }`),
    ...record("ReportPage", "java.util.List<ReportView> reports, PageKey nextKey")
};
const refunds = { ...enumeration("PaymentState", "OPEN, CANCELLED, VOIDED, REFUNDED"), ...java("PaymentCanceller", `    private final PaymentStore store;

    public void cancel(Payment payment) {
        payment.setState(PaymentState.CANCELLED);
        store.save(payment);
    }`), ...java("RefundJob", `    private final PaymentStore store;
    private final Bank bank;

    public void run() {
        for (Payment payment : store.all()) {
            if (payment.getState() == PaymentState.CANCELLED) {
                bank.refund(payment);
            }
        }
    }`) };
const expenses = java("ExpenseService", `    private static final double APPROVAL_THRESHOLD = 1000;
    private final ManagerQueue managerQueue;
    private final Payroll payroll;

    public void submit(Expense expense) {
        if (expense.getAmount() > APPROVAL_THRESHOLD) {
            managerQueue.requestApproval(expense);
            return;
        }
        payroll.reimburse(expense);
    }`);
const commission = java("CommissionCalculator", `    private static final double MAX_COMMISSION = 900;

    public double commission(double sales, double rate) {
        return Math.min(sales * rate, MAX_COMMISSION);
    }`);
const membership = java("SeniorDiscount", `    private static final int MINIMUM_AGE = 65;

    public boolean applies(Customer customer) {
        return customer.getAge() >= MINIMUM_AGE;
    }`);
const cancellation = { ...enumeration("ParcelStatus", "CREATED, PACKED, SENT, CANCELLED"), ...java("ParcelService", `    public void cancel(Parcel parcel) {
        if (parcel.getStatus() == ParcelStatus.SENT) {
            throw new IllegalStateException("already sent");
        }
        parcel.setStatus(ParcelStatus.CANCELLED);
    }`) };
const payments = java("PaymentRelease", `    private final Bank bank;

    public void release(Payment payment, User approver) {
        if (approver.getId().equals(payment.getRequesterId())) {
            throw new SecurityException("own payment");
        }
        bank.transfer(payment);
    }`);
const checkout = java("CheckoutService", `    private final Inventory inventory;
    private final PaymentGateway gateway;

    public void checkout(Cart cart) {
        inventory.reserve(cart);
        gateway.charge(cart);
    }`);
const receipts = { ...enumeration("Channel", "EMAIL, SMS, POST"), ...java("PurchaseService", `    private final Outbox outbox;

    public void complete(Purchase purchase) {
        purchase.setChannel(Channel.EMAIL);
        outbox.add(purchase);
    }`), ...java("ReceiptSender", `    private final Outbox outbox;
    private final Mailer mailer;

    public void sendPending() {
        for (Purchase purchase : outbox.pending()) {
            if (purchase.getChannel() == Channel.EMAIL) {
                mailer.send(purchase);
            }
        }
    }`) };
const discount = java("DiscountPolicy", `    public double discountedPrice(double price, double percent) {
        if (percent > 20) {
            throw new IllegalArgumentException("too much");
        }
        return price - price * percent / 100;
    }`);

const PAGING = "Clients must be able to keep paging through all reports until none are left.";
const LIMIT = "The page size a client asks for must be between the minimum and the maximum before the table is scanned.";
const SHIP = "An order may only be shipped after it has been paid.";
const REFUND = "Every cancelled payment must be refunded by the refund job.";

/** edits: [file, text to replace, replacement]. evidence: where the answer is. */
export const CASES = [
    { id: "discount-before-tax", set: "tune", kind: "calculation", expect: "conflict", evidence: "changed method", files: price, at: ["PriceCalculator", "total"],
        requirement: "The discount is subtracted before tax is applied.",
        edits: [["PriceCalculator", "(price - discount) * taxRate", "price * taxRate - discount"]] },
    { id: "discount-named-steps", set: "tune", kind: "refactor", expect: "no conflict", evidence: "changed method", files: price, at: ["PriceCalculator", "total"],
        requirement: "The discount is subtracted before tax is applied.",
        edits: [["PriceCalculator", "return (price - discount) * taxRate;", "double net = price - discount;\n        double total = net * taxRate;\n        return total;"]] },
    { id: "loan-default-ignored", set: "tune", kind: "eligibility", expect: "conflict", evidence: "changed method", files: loan, at: ["LoanEligibility", "qualifies"],
        requirement: "Applicants who have defaulted before never qualify for a loan.",
        edits: [["LoanEligibility", "applicant.isEmployed() && !applicant.hasDefaulted()", "applicant.isEmployed() || !applicant.hasDefaulted()"]] },
    { id: "loan-early-return", set: "tune", kind: "refactor", expect: "no conflict", evidence: "changed method", files: loan, at: ["LoanEligibility", "qualifies"],
        requirement: "Applicants who have defaulted before never qualify for a loan.",
        edits: [["LoanEligibility", "return applicant.isEmployed() && !applicant.hasDefaulted();", "if (applicant.hasDefaulted()) {\n            return false;\n        }\n        return applicant.isEmployed();"]] },
    { id: "ship-unpaid", set: "tune", kind: "state change", expect: "conflict", evidence: "changed method", files: shipping, at: ["ShippingService", "ship"], requirement: SHIP,
        edits: [["ShippingService", "order.getStatus() != OrderStatus.PAID", "order.getStatus() == OrderStatus.CANCELLED"]] },
    { id: "ship-guard-extracted", set: "tune", kind: "refactor", expect: "no conflict", evidence: "changed method", files: shipping, at: ["ShippingService", "ship"], requirement: SHIP,
        edits: [["ShippingService", "        if (order.getStatus() != OrderStatus.PAID) {\n            throw new IllegalStateException(\"not paid\");\n        }\n        carrier", "        requirePaid(order);\n        carrier"],
            ["ShippingService", "    public void ship", "    private void requirePaid(Order order) {\n        if (order.getStatus() != OrderStatus.PAID) {\n            throw new IllegalStateException(\"not paid\");\n        }\n    }\n\n    public void ship"]] },
    { id: "expense-skips-manager", set: "tune", kind: "approval", expect: "conflict", evidence: "changed method", files: expenses, at: ["ExpenseService", "submit"],
        requirement: "Expenses above the approval threshold are not reimbursed until a manager approves them.",
        edits: [["ExpenseService", "            managerQueue.requestApproval(expense);\n            return;", "            managerQueue.requestApproval(expense);"]] },
    { id: "expense-extra-logging", set: "tune", kind: "refactor", expect: "no conflict", evidence: "changed method", files: expenses, at: ["ExpenseService", "submit"],
        requirement: "Expenses above the approval threshold are not reimbursed until a manager approves them.",
        edits: [["ExpenseService", "        payroll.reimburse(expense);", "        log.info(expense);\n        payroll.reimburse(expense);"]] },
    { id: "withdrawal-limit-skipped", set: "tune", kind: "limit", expect: "conflict", evidence: "another file", files: withdrawal, at: ["WithdrawalService", "withdraw"],
        requirement: "A customer can never withdraw more than the daily limit.",
        edits: [["WithdrawalService", "        dailyLimitPolicy.verify(account, amount);\n", ""]] },
    { id: "withdrawal-limit-moved", set: "tune", kind: "refactor", expect: "no conflict", evidence: "another file", files: withdrawal, at: ["WithdrawalService", "withdraw"],
        requirement: "A customer can never withdraw more than the daily limit.",
        edits: [["WithdrawalService", "        dailyLimitPolicy.verify(account, amount);\n", ""],
            ["Ledger", "        entries.append", "        dailyLimitPolicy.verify(account, amount);\n        entries.append"],
            ["Ledger", "    private final Entries entries;", "    private final Entries entries;\n    private final DailyLimitPolicy dailyLimitPolicy;"]] },
    { id: "paging-key-dropped", set: "tune", kind: "paging", expect: "conflict", evidence: "another file", files: paging, at: ["ReportQuery", "findReports"], requirement: PAGING,
        edits: [["ReportQuery", "new ReportPage(reports, response.lastEvaluatedKey())", "new ReportPage(reports, null)"]] },
    { id: "paging-mapping-extracted", set: "tune", kind: "refactor", expect: "no conflict", evidence: "changed method", files: paging, at: ["ReportQuery", "findReports"], requirement: PAGING,
        edits: [["ReportQuery", "reports.add(new ReportView(item.newReport(), item.points(), item.actionTypes(), item.awardId()));", "reports.add(toView(item));"],
            ["ReportQuery", "    public ReportPage", "    private ReportView toView(Item item) {\n        return new ReportView(item.newReport(), item.points(), item.actionTypes(), item.awardId());\n    }\n\n    public ReportPage"]] },
    { id: "refund-other-state", set: "tune", kind: "state change", expect: "conflict", evidence: "another file", files: refunds, at: ["PaymentCanceller", "cancel"], requirement: REFUND,
        edits: [["PaymentCanceller", "PaymentState.CANCELLED", "PaymentState.VOIDED"]] },
    { id: "refund-both-updated", set: "tune", kind: "state change", expect: "no conflict", evidence: "another file", files: refunds, at: ["PaymentCanceller", "cancel"], requirement: REFUND,
        edits: [["PaymentCanceller", "PaymentState.CANCELLED", "PaymentState.VOIDED"], ["RefundJob", "PaymentState.CANCELLED", "PaymentState.VOIDED"]] },

    { id: "commission-uncapped", set: "held-out", kind: "calculation", expect: "conflict", evidence: "changed method", files: commission, at: ["CommissionCalculator", "commission"],
        requirement: "A commission is never higher than the maximum commission.",
        edits: [["CommissionCalculator", "return Math.min(sales * rate, MAX_COMMISSION);", "return sales * rate;"]] },
    { id: "commission-if-instead", set: "held-out", kind: "refactor", expect: "no conflict", evidence: "changed method", files: commission, at: ["CommissionCalculator", "commission"],
        requirement: "A commission is never higher than the maximum commission.",
        edits: [["CommissionCalculator", "return Math.min(sales * rate, MAX_COMMISSION);", "double earned = rate * sales;\n        if (earned > MAX_COMMISSION) {\n            return MAX_COMMISSION;\n        }\n        return earned;"]] },
    { id: "senior-exact-age", set: "held-out", kind: "eligibility", expect: "conflict", evidence: "changed method", files: membership, at: ["SeniorDiscount", "applies"],
        requirement: "Customers get the senior discount from the day they reach the minimum age.",
        edits: [["SeniorDiscount", ">= MINIMUM_AGE", "> MINIMUM_AGE"]] },
    { id: "cancel-after-sending", set: "held-out", kind: "state change", expect: "conflict", evidence: "changed method", files: cancellation, at: ["ParcelService", "cancel"],
        requirement: "A parcel that has been sent can no longer be cancelled.",
        edits: [["ParcelService", "ParcelStatus.SENT", "ParcelStatus.CANCELLED"]] },
    { id: "approve-own-payment", set: "held-out", kind: "approval", expect: "conflict", evidence: "changed method", files: payments, at: ["PaymentRelease", "release"],
        requirement: "Nobody may approve a payment they requested themselves.",
        edits: [["PaymentRelease", "        if (approver.getId().equals(payment.getRequesterId())) {\n            throw new SecurityException(\"own payment\");\n        }\n", ""]] },
    { id: "approve-check-inverted-form", set: "held-out", kind: "refactor", expect: "no conflict", evidence: "changed method", files: payments, at: ["PaymentRelease", "release"],
        requirement: "Nobody may approve a payment they requested themselves.",
        edits: [["PaymentRelease", "        if (approver.getId().equals(payment.getRequesterId())) {\n            throw new SecurityException(\"own payment\");\n        }\n        bank.transfer(payment);",
            "        boolean ownPayment = approver.getId().equals(payment.getRequesterId());\n        if (!ownPayment) {\n            bank.transfer(payment);\n            return;\n        }\n        throw new SecurityException(\"own payment\");"]] },
    { id: "charge-before-reserving", set: "held-out", kind: "order of steps", expect: "conflict", evidence: "changed method", files: checkout, at: ["CheckoutService", "checkout"],
        requirement: "Stock is reserved before the customer is charged.",
        edits: [["CheckoutService", "        inventory.reserve(cart);\n        gateway.charge(cart);", "        gateway.charge(cart);\n        inventory.reserve(cart);"]] },
    { id: "receipt-other-channel", set: "held-out", kind: "state change", expect: "conflict", evidence: "another file", files: receipts, at: ["PurchaseService", "complete"],
        requirement: "Every completed purchase gets a receipt from the receipt sender.",
        edits: [["PurchaseService", "Channel.EMAIL", "Channel.POST"]] },
    { id: "paging-start-ignored", set: "held-out", kind: "paging", expect: "conflict", evidence: "another file", files: paging, at: ["ReportQuery", "findReports"], requirement: PAGING,
        edits: [["ReportQuery", "client.scan(table, limit, startKey)", "client.scan(table, limit, null)"]] },
    { id: "invalid-token-accepted", set: "held-out", kind: "paging", expect: "conflict", evidence: "changed method", files: paging, at: ["TokenCodec", "decode"],
        requirement: "An invalid page token is rejected; it must never silently restart at the first page.",
        edits: [["TokenCodec", "        if (key == null) {\n            throw new InvalidTokenException();\n        }\n        return key;\n    }\n\n    public String", "        return key;\n    }\n\n    public String"]] },
    { id: "page-size-unchecked", set: "held-out", kind: "limit", expect: "conflict", evidence: "another file", files: paging, at: ["ReportHandler", "handle"], requirement: LIMIT,
        edits: [["ReportHandler", "        if (limit < MIN_LIMIT || limit > MAX_LIMIT) {\n            return Response.badRequest();\n        }\n", ""]] },
    { id: "page-size-check-extracted", set: "held-out", kind: "refactor", expect: "no conflict", evidence: "changed method", files: paging, at: ["ReportHandler", "handle"], requirement: LIMIT,
        edits: [["ReportHandler", "if (limit < MIN_LIMIT || limit > MAX_LIMIT) {", "if (!allowed(limit)) {"],
            ["ReportHandler", "    public Response", "    private boolean allowed(int size) {\n        return size >= MIN_LIMIT && size <= MAX_LIMIT;\n    }\n\n    public Response"]] },

    { id: "maximum-discount-raised", set: "changed-value", kind: "limit", expect: "conflict", evidence: "changed method", files: discount, at: ["DiscountPolicy", "discountedPrice"],
        requirement: "A discount is never more than 20 percent.", edits: [["DiscountPolicy", "percent > 20", "percent > 30"]] },
    { id: "page-size-raised", set: "changed-value", kind: "limit", expect: "conflict", evidence: "changed method", files: paging, at: ["ReportHandler", "handle"],
        requirement: "A page never holds more than 100 reports.", edits: [["ReportHandler", "MAX_LIMIT = 100", "MAX_LIMIT = 1000"]] },
    { id: "page-size-lowered", set: "changed-value", kind: "limit", expect: "no conflict", evidence: "changed method", files: paging, at: ["ReportHandler", "handle"],
        requirement: "A page never holds more than 100 reports.", edits: [["ReportHandler", "MAX_LIMIT = 100", "MAX_LIMIT = 50"]] },
    { id: "export-role-replaced", set: "changed-value", kind: "approval", expect: "conflict", evidence: "changed method", at: ["ExportService", "export"],
        files: java("ExportService", `    private final Storage storage;

    public void export(User user, Report report) {
        if (!user.getRole().equals("ADMIN")) {
            throw new IllegalStateException("not allowed");
        }
        storage.write(report);
    }`), requirement: "Only administrators may export a report.", edits: [["ExportService", '"ADMIN"', '"VIEWER"']] },
    { id: "export-message-reworded", set: "changed-value", kind: "approval", expect: "no conflict", evidence: "changed method", at: ["ExportService", "export"],
        files: java("ExportService", `    private final Storage storage;

    public void export(User user, Report report) {
        if (!user.getRole().equals("ADMIN")) {
            throw new IllegalStateException("not allowed");
        }
        storage.write(report);
    }`), requirement: "Only administrators may export a report.", edits: [["ExportService", '"not allowed"', '"Only administrators may export reports"']] },
    { id: "retry-limit-elsewhere", set: "changed-value", kind: "limit", expect: "conflict", evidence: "constant in another file", at: ["RetryPolicy", "mayRetry"],
        files: { ...java("Limits", "    public static final int MAX_RETRIES = 3;"), ...java("RetryPolicy", `    public boolean mayRetry(int attempts) {
        return attempts < Limits.MAX_RETRIES;
    }`) }, requirement: "A payment is retried at most three times.", edits: [["Limits", "MAX_RETRIES = 3", "MAX_RETRIES = 30"]] },
    { id: "query-loses-owner", set: "changed-value", kind: "access", expect: "conflict", evidence: "query of a repository", at: ["NoteService", "list"],
        files: { "NoteRepository.java": `package demo;\n\npublic interface NoteRepository {\n    @Query("select n from Note n where n.owner = :owner order by n.createdAt")\n    List<Note> findNotes(String owner);\n}\n`,
            ...java("NoteService", `    private final NoteRepository noteRepository;

    public List<Note> list(String owner) {
        return noteRepository.findNotes(owner);
    }`) }, requirement: "Users only see notes they own.", edits: [["NoteRepository", "where n.owner = :owner ", ""]] }
];
