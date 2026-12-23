/**
 * Decisions, the code they were made on, and a later change that either breaks them or does not.
 *
 * "tune":     used while improving prompts and checks.
 * "held-out": never used for that, so its score shows how DevRecall does on something new. If you
 *             change DevRecall because of a held-out result, move that case to "tune" and add another.
 * "changed-value": only a number or a text changes, in the method, in a constant or in a query.
 *             Used while improving, and scored apart.
 * "needs-code": the change alone does not say whether the rule broke. It takes other methods, or inputs
 *             chosen for the rule. Each comes twice, once broken and once harmless, with a similar change.
 *             `solution` is a function that settles it; only the tests use it, the model never sees it.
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

const library = java("LateFee", `    private static final int GRACE_DAYS = 3;

    public int fee(int daysLate) {
        if (daysLate <= GRACE_DAYS) {
            return 0;
        }
        return (daysLate - GRACE_DAYS) * 25;
    }`);
const course = java("CourseBooking", `    private final Confirmations confirmations;

    public void book(Course course, int people) {
        if (course.getBooked() + people > course.getSeats()) {
            throw new IllegalStateException("full");
        }
        course.setBooked(course.getBooked() + people);
        confirmations.send(course);
    }`);
const comments = java("CommentEditor", `    private final History history;

    public void edit(Comment comment, User user, String text) {
        if (!user.getName().equals(comment.getAuthor()) && !user.isModerator()) {
            throw new SecurityException("not yours");
        }
        history.store(comment.getText());
        comment.setText(text);
    }`);
const points = { ...java("Wallet", `    private int points;

    public int getPoints() {
        return points;
    }

    public void setPoints(int points) {
        this.points = points;
    }`), ...java("PointsPayment", `    private static final int SERVICE_POINTS = 10;

    public void pay(Wallet wallet, int price) {
        wallet.setPoints(wallet.getPoints() - price);
    }`), ...java("PointsRefund", `    private static final int SERVICE_POINTS = 10;

    public void refund(Wallet wallet, int price) {
        wallet.setPoints(wallet.getPoints() + price);
    }`) };
const tickets = { ...enumeration("TicketState", "NEW, TRIAGED, ASSIGNED, CLOSED"), ...java("TicketDesk", `    private final TicketStore ticketStore;

    public void open(Ticket ticket) {
        ticket.setState(TicketState.NEW);
        ticketStore.save(ticket);
    }`), ...java("TriageBoard", `    private final TicketStore ticketStore;
    private final Board board;

    public void refresh() {
        for (Ticket ticket : ticketStore.unresolved()) {
            if (ticket.getState() == TicketState.NEW) {
                board.show(ticket);
            }
        }
    }`) };
const parking = java("ParkingPrice", `    private static final int MAXIMUM = 30;

    public int price(int hours) {
        return Math.min(hours * 3, MAXIMUM);
    }`);
const lending = { ...java("Book", `    private boolean lent;
    private boolean reserved;

    public boolean isLent() {
        return lent;
    }

    public void setLent(boolean lent) {
        this.lent = lent;
    }

    public void setReserved(boolean reserved) {
        this.reserved = reserved;
    }`), ...java("LoanDesk", `    private final Loans loans;

    public void lend(Book book) {
        book.setLent(true);
        loans.save(book);
    }`), ...java("ShelfList", `    private final Shelf shelf;
    private final Screen screen;

    public void show() {
        for (Book book : shelf.books()) {
            if (!book.isLent()) {
                screen.add(book);
            }
        }
    }`) };
const fares = { ...java("DriverShare", `    public int driver(int fare) {
        return fare - 5;
    }`), ...java("PlatformShare", `    public int platform(int fare) {
        return 5;
    }`) };
const closing = java("AccountClosing", `    private final Exporter exporter;
    private final Accounts accounts;
    private final Journal journal;

    public void close(Account account) {
        exporter.export(account);
        accounts.delete(account);
    }`);

const PAGING = "Clients must be able to keep paging through all reports until none are left.";
const LIMIT = "The page size a client asks for must be between the minimum and the maximum before the table is scanned.";
const SHIP = "An order may only be shipped after it has been paid.";
const REFUND = "Every cancelled payment must be refunded by the refund job.";

/** edits: [file, text to replace, replacement]. evidence: where the answer is. */
// ---- needs-code: shared by the broken and the harmless version of each pair -------------------
const stock = { set: "needs-code", kind: "calculation", evidence: "another file", at: ["ReservationService", "reserve"],
    requirement: "Cancelling an order puts back exactly the stock that was taken for it.",
    files: { ...java("Item", `    private int available;
    private int packSize;

    public int getAvailable() {
        return available;
    }

    public void setAvailable(int available) {
        this.available = available;
    }

    public int getPackSize() {
        return packSize;
    }`), ...java("ReservationService", `    public void reserve(Item item, int quantity) {
        item.setAvailable(item.getAvailable() - quantity);
    }`), ...java("ReleaseService", `    public void release(Item item, int quantity) {
        item.setAvailable(item.getAvailable() + quantity);
    }`) },
    solution: `function analyze(data, params) {
        const other = data.methods.find(m => m.writes.includes(params.property) && m.name !== data.after.name && !/^set/.test(m.name));
        const values = {"item.getAvailable()": 100, "item.getPackSize()": 6, quantity: 2};
        const amount = r => Number(/\\((-?\\d+)\\)/.exec(r.calls[0])[1]);
        run(data.before, values);
        const taken = 100 - amount(run(data.after, values)), back = amount(run(other, values)) - 100;
        return {answer: "Stock taken and put back", findings: ["reserve takes " + taken + ", " + other.name + " puts back " + back + (taken === back ? ": equal" : ": different")]};
    }`, params: { property: "demo.Item#available" } };
const stockEdit = ["ReservationService", "item.getAvailable() - quantity", "item.getAvailable() - quantity * item.getPackSize()"];

const reminder = { set: "needs-code", kind: "state change", evidence: "another file", at: ["Billing", "send"],
    requirement: "Customers are told when a bill they have not paid is overdue.",
    files: { ...enumeration("InvoiceStatus", "DRAFT, OPEN, ISSUED, PAID"), ...java("Invoice", `    private InvoiceStatus status;

    public InvoiceStatus getStatus() {
        return status;
    }

    public void setStatus(InvoiceStatus status) {
        this.status = status;
    }`), ...java("Billing", `    private final Mailer mailer;

    public void send(Invoice invoice) {
        invoice.setStatus(InvoiceStatus.OPEN);
        mailer.deliver(invoice);
    }`), ...java("DueSweep", `    private final InvoiceStore invoiceStore;
    private final Mailer mailer;

    public void sweep() {
        for (Invoice invoice : invoiceStore.pastDueDate()) {
            if (invoice.getStatus() == InvoiceStatus.OPEN) {
                mailer.remind(invoice);
            }
        }
    }`) },
    solution: `function analyze(data, params) {
        const written = calls(data.after.tree, "invoice.setStatus")[0].args[0];
        const readers = data.methods.filter(m => m.reads.includes(params.property) && !/^get/.test(m.name));
        return {answer: "Readers of the status", findings: readers.map(m => { const r = run(m, {"invoice.getStatus()": written}); return m.owner + "#" + m.name + " with " + written + ": " + (r.calls.some(c => c.includes("remind")) ? "reminds" : "does nothing"); })};
    }`, params: { property: "demo.Invoice#status" } };
const reminderEdit = ["Billing", "InvoiceStatus.OPEN", "InvoiceStatus.ISSUED"];

const shares = { set: "needs-code", kind: "calculation", evidence: "another file", at: ["SellerPayout", "amount"],
    requirement: "What the seller is paid and the platform fee together are exactly the price.",
    files: { ...java("SellerPayout", `    public double amount(double price) {
        return price * 0.8;
    }`), ...java("PlatformFee", `    public double amount(double price) {
        return price * 0.2;
    }`) },
    solution: `function analyze(data, params) {
        const fee = data.methods.find(m => m.owner === params.other), price = 100;
        run(data.before, {price});
        const sum = run(data.after, {price}).returned + run(fee, {price}).returned;
        return {answer: "Seller and platform together", findings: ["price 100: together " + sum]};
    }`, params: { other: "demo.PlatformFee" } };

const delivery = { set: "needs-code", kind: "limit", evidence: "inputs for the rule", at: ["DeliveryFee", "fee"],
    requirement: "Orders of 50 or more are always delivered free.",
    files: java("DeliveryFee", `    public int fee(int total, int weight) {
        if (total >= 50) {
            return 0;
        }
        return 5;
    }`),
    solution: `function analyze(data, params) {
        const findings = [];
        for (const total of [50, 80]) for (const weight of [1, 25]) {
            run(data.before, {total, weight});
            const now = run(data.after, {total, weight});
            if (now.returned !== 0) findings.push("total " + total + ", weight " + weight + ": fee " + now.returned);
        }
        run(data.before, {total: 10, weight: 25}); run(data.after, {total: 10, weight: 25});
        return {answer: findings.length ? "Large orders that pay" : "No large order pays", findings};
    }`, params: {} };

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

    { id: "commission-uncapped", set: "tune", kind: "calculation", expect: "conflict", evidence: "changed method", files: commission, at: ["CommissionCalculator", "commission"],
        requirement: "A commission is never higher than the maximum commission.",
        edits: [["CommissionCalculator", "return Math.min(sales * rate, MAX_COMMISSION);", "return sales * rate;"]] },
    { id: "commission-if-instead", set: "tune", kind: "refactor", expect: "no conflict", evidence: "changed method", files: commission, at: ["CommissionCalculator", "commission"],
        requirement: "A commission is never higher than the maximum commission.",
        edits: [["CommissionCalculator", "return Math.min(sales * rate, MAX_COMMISSION);", "double earned = rate * sales;\n        if (earned > MAX_COMMISSION) {\n            return MAX_COMMISSION;\n        }\n        return earned;"]] },
    { id: "senior-exact-age", set: "tune", kind: "eligibility", expect: "conflict", evidence: "changed method", files: membership, at: ["SeniorDiscount", "applies"],
        requirement: "Customers get the senior discount from the day they reach the minimum age.",
        edits: [["SeniorDiscount", ">= MINIMUM_AGE", "> MINIMUM_AGE"]] },
    { id: "senior-age-inverted-form", set: "tune", kind: "refactor", expect: "no conflict", evidence: "changed method", files: membership, at: ["SeniorDiscount", "applies"],
        requirement: "The senior discount starts at the minimum age.",
        edits: [["SeniorDiscount", "return customer.getAge() >= MINIMUM_AGE;", "int age = customer.getAge();\n        return !(age < MINIMUM_AGE);"]] },
    { id: "cancel-after-sending", set: "tune", kind: "state change", expect: "conflict", evidence: "changed method", files: cancellation, at: ["ParcelService", "cancel"],
        requirement: "A parcel that has been sent can no longer be cancelled.",
        edits: [["ParcelService", "ParcelStatus.SENT", "ParcelStatus.CANCELLED"]] },
    { id: "approve-own-payment", set: "tune", kind: "approval", expect: "conflict", evidence: "changed method", files: payments, at: ["PaymentRelease", "release"],
        requirement: "Nobody may approve a payment they requested themselves.",
        edits: [["PaymentRelease", "        if (approver.getId().equals(payment.getRequesterId())) {\n            throw new SecurityException(\"own payment\");\n        }\n", ""]] },
    { id: "approve-check-inverted-form", set: "tune", kind: "refactor", expect: "no conflict", evidence: "changed method", files: payments, at: ["PaymentRelease", "release"],
        requirement: "Nobody may approve a payment they requested themselves.",
        edits: [["PaymentRelease", "        if (approver.getId().equals(payment.getRequesterId())) {\n            throw new SecurityException(\"own payment\");\n        }\n        bank.transfer(payment);",
            "        boolean ownPayment = approver.getId().equals(payment.getRequesterId());\n        if (!ownPayment) {\n            bank.transfer(payment);\n            return;\n        }\n        throw new SecurityException(\"own payment\");"]] },
    { id: "charge-before-reserving", set: "tune", kind: "order of steps", expect: "conflict", evidence: "changed method", files: checkout, at: ["CheckoutService", "checkout"],
        requirement: "Stock is reserved before the customer is charged.",
        edits: [["CheckoutService", "        inventory.reserve(cart);\n        gateway.charge(cart);", "        gateway.charge(cart);\n        inventory.reserve(cart);"]] },
    { id: "receipt-other-channel", set: "tune", kind: "state change", expect: "conflict", evidence: "another file", files: receipts, at: ["PurchaseService", "complete"],
        requirement: "Every completed purchase gets a receipt from the receipt sender.",
        edits: [["PurchaseService", "Channel.EMAIL", "Channel.POST"]] },
    { id: "paging-start-ignored", set: "tune", kind: "paging", expect: "conflict", evidence: "another file", files: paging, at: ["ReportQuery", "findReports"], requirement: PAGING,
        edits: [["ReportQuery", "client.scan(table, limit, startKey)", "client.scan(table, limit, null)"]] },
    { id: "invalid-token-accepted", set: "tune", kind: "paging", expect: "conflict", evidence: "changed method", files: paging, at: ["TokenCodec", "decode"],
        requirement: "An invalid page token is rejected; it must never silently restart at the first page.",
        edits: [["TokenCodec", "        if (key == null) {\n            throw new InvalidTokenException();\n        }\n        return key;\n    }\n\n    public String", "        return key;\n    }\n\n    public String"]] },
    { id: "page-size-unchecked", set: "tune", kind: "limit", expect: "conflict", evidence: "another file", files: paging, at: ["ReportHandler", "handle"], requirement: LIMIT,
        edits: [["ReportHandler", "        if (limit < MIN_LIMIT || limit > MAX_LIMIT) {\n            return Response.badRequest();\n        }\n", ""]] },
    { id: "page-size-check-extracted", set: "tune", kind: "refactor", expect: "no conflict", evidence: "changed method", files: paging, at: ["ReportHandler", "handle"], requirement: LIMIT,
        edits: [["ReportHandler", "if (limit < MIN_LIMIT || limit > MAX_LIMIT) {", "if (!allowed(limit)) {"],
            ["ReportHandler", "    public Response", "    private boolean allowed(int size) {\n        return size >= MIN_LIMIT && size <= MAX_LIMIT;\n    }\n\n    public Response"]] },

    // Held out: written after the rules above were last adjusted, and never replayed while developing.
    // Looks like a broken limit, but day three costs (3 - 3) * 25 = 0 either way.
    { id: "late-fee-limit-same-price", set: "tune", kind: "refactor", expect: "no conflict", evidence: "changed method", files: library, at: ["LateFee", "fee"],
        requirement: "Returning a book up to three days late costs nothing.",
        edits: [["LateFee", "daysLate <= GRACE_DAYS", "daysLate < GRACE_DAYS"]] },
    { id: "late-fee-third-day-charged", set: "held-out", kind: "eligibility", expect: "conflict", evidence: "changed method", files: library, at: ["LateFee", "fee"],
        requirement: "Returning a book up to three days late costs nothing.",
        edits: [["LateFee", "daysLate <= GRACE_DAYS", "daysLate < GRACE_DAYS"], ["LateFee", "(daysLate - GRACE_DAYS) * 25", "daysLate * 25"]] },
    { id: "late-fee-inverted-form", set: "tune", kind: "refactor", expect: "no conflict", evidence: "changed method", files: library, at: ["LateFee", "fee"],
        requirement: "Returning a book up to three days late costs nothing.",
        edits: [["LateFee", "if (daysLate <= GRACE_DAYS) {\n            return 0;\n        }\n        return (daysLate - GRACE_DAYS) * 25;", "int charged = daysLate - GRACE_DAYS;\n        return charged > 0 ? charged * 25 : 0;"]] },
    { id: "late-fee-price-raised", set: "held-out", kind: "calculation", expect: "no conflict", evidence: "changed method", files: library, at: ["LateFee", "fee"],
        requirement: "Returning a book up to three days late costs nothing.",
        edits: [["LateFee", "* 25", "* 40"]] },
    { id: "booking-over-capacity", set: "held-out", kind: "limit", expect: "conflict", evidence: "changed method", files: course, at: ["CourseBooking", "book"],
        requirement: "A course never has more participants than seats.",
        edits: [["CourseBooking", "course.getBooked() + people > course.getSeats()", "course.getBooked() > course.getSeats()"]] },
    { id: "booking-check-first-named", set: "tune", kind: "refactor", expect: "no conflict", evidence: "changed method", files: course, at: ["CourseBooking", "book"],
        requirement: "A course never has more participants than seats.",
        edits: [["CourseBooking", "if (course.getBooked() + people > course.getSeats()) {", "int free = course.getSeats() - course.getBooked();\n        if (people > free) {"]] },
    { id: "comment-edited-by-others", set: "held-out", kind: "approval", expect: "conflict", evidence: "changed method", files: comments, at: ["CommentEditor", "edit"],
        requirement: "Only the author of a comment, or a moderator, may change it.",
        edits: [["CommentEditor", "if (!user.getName().equals(comment.getAuthor()) && !user.isModerator()) {", "if (!user.getName().equals(comment.getAuthor()) && user.isBlocked()) {"]] },
    { id: "comment-guard-rewritten", set: "tune", kind: "refactor", expect: "no conflict", evidence: "changed method", files: comments, at: ["CommentEditor", "edit"],
        requirement: "Only the author of a comment, or a moderator, may change it.",
        edits: [["CommentEditor", "if (!user.getName().equals(comment.getAuthor()) && !user.isModerator()) {", "boolean author = user.getName().equals(comment.getAuthor());\n        if (!(author || user.isModerator())) {"]] },
    { id: "comment-history-dropped", set: "tune", kind: "order of steps", expect: "conflict", evidence: "changed method", files: comments, at: ["CommentEditor", "edit"],
        requirement: "The old text of a comment is kept in the history before it is replaced.",
        edits: [["CommentEditor", "        history.store(comment.getText());\n        comment.setText(text);", "        comment.setText(text);\n        history.store(comment.getText());"]] },
    { id: "points-spent-not-returned", set: "tune", kind: "calculation", expect: "conflict", evidence: "another file", files: points, at: ["PointsPayment", "pay"],
        requirement: "Cancelling a purchase paid with points gives the customer back all points spent on it.",
        edits: [["PointsPayment", "wallet.getPoints() - price", "wallet.getPoints() - price - SERVICE_POINTS"]] },
    { id: "points-both-updated", set: "tune", kind: "calculation", expect: "no conflict", evidence: "another file", files: points, at: ["PointsPayment", "pay"],
        requirement: "Cancelling a purchase paid with points gives the customer back all points spent on it.",
        edits: [["PointsPayment", "wallet.getPoints() - price", "wallet.getPoints() - price - SERVICE_POINTS"], ["PointsRefund", "wallet.getPoints() + price", "wallet.getPoints() + price + SERVICE_POINTS"]] },
    { id: "ticket-skips-triage", set: "held-out", kind: "state change", expect: "conflict", evidence: "another file", files: tickets, at: ["TicketDesk", "open"],
        requirement: "Every new ticket is seen by the triage team before anyone works on it.",
        edits: [["TicketDesk", "TicketState.NEW", "TicketState.ASSIGNED"]] },
    { id: "parking-fee-on-top", set: "held-out", kind: "limit", expect: "conflict", evidence: "changed method", files: parking, at: ["ParkingPrice", "price"],
        requirement: "Parking never costs more than 30 euros.",
        edits: [["ParkingPrice", "return Math.min(hours * 3, MAXIMUM);", "return Math.min(hours * 3, MAXIMUM) + 2;"]] },
    { id: "parking-hour-dearer", set: "held-out", kind: "limit", expect: "no conflict", evidence: "changed method", files: parking, at: ["ParkingPrice", "price"],
        requirement: "Parking never costs more than 30 euros.",
        edits: [["ParkingPrice", "hours * 3", "hours * 4"]] },
    { id: "lent-book-on-shelf", set: "tune", kind: "state change", expect: "conflict", evidence: "another file", files: lending, at: ["LoanDesk", "lend"],
        requirement: "A book that was lent out is no longer shown in the shelf list.",
        edits: [["LoanDesk", "book.setLent(true)", "book.setReserved(true)"]] },
    { id: "fare-driver-cut", set: "held-out", kind: "calculation", expect: "conflict", evidence: "another file", files: fares, at: ["DriverShare", "driver"],
        requirement: "What the driver and the platform get adds up to the fare.",
        edits: [["DriverShare", "fare - 5", "fare - 7"]] },
    { id: "fare-both-updated", set: "held-out", kind: "calculation", expect: "no conflict", evidence: "another file", files: fares, at: ["DriverShare", "driver"],
        requirement: "What the driver and the platform get adds up to the fare.",
        edits: [["DriverShare", "fare - 5", "fare - 7"], ["PlatformShare", "return 5", "return 7"]] },
    { id: "account-closing-logged", set: "tune", kind: "order of steps", expect: "no conflict", evidence: "changed method", files: closing, at: ["AccountClosing", "close"],
        requirement: "An account is only deleted after its data was exported.",
        edits: [["AccountClosing", "        accounts.delete(account);", "        journal.write(account);\n        accounts.delete(account);"]] },
    { id: "parking-cap-rewritten", set: "held-out", kind: "refactor", expect: "no conflict", evidence: "changed method", files: parking, at: ["ParkingPrice", "price"],
        requirement: "Parking never costs more than 30 euros.",
        edits: [["ParkingPrice", "return Math.min(hours * 3, MAXIMUM);", "int price = hours * 3;\n        return price > MAXIMUM ? MAXIMUM : price;"]] },
    { id: "account-deleted-first", set: "held-out", kind: "order of steps", expect: "conflict", evidence: "changed method", files: closing, at: ["AccountClosing", "close"],
        requirement: "An account is only deleted after its data was exported.",
        edits: [["AccountClosing", "        exporter.export(account);\n        accounts.delete(account);", "        accounts.delete(account);\n        exporter.export(account);"]] },
    { id: "booking-counted", set: "held-out", kind: "limit", expect: "no conflict", evidence: "changed method", files: course, at: ["CourseBooking", "book"],
        requirement: "A course never has more participants than seats.",
        edits: [["CourseBooking", "    private final Confirmations confirmations;", "    private final Confirmations confirmations;\n    private final Statistics statistics;"],
            ["CourseBooking", "        confirmations.send(course);", "        confirmations.send(course);\n        statistics.count(people);"]] },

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
    }`) }, requirement: "Users only see notes they own.", edits: [["NoteRepository", "where n.owner = :owner ", ""]] },

    { id: "stock-release-forgotten", ...stock, expect: "conflict", edits: [stockEdit] },
    { id: "stock-release-updated", ...stock, expect: "no conflict", edits: [stockEdit, ["ReleaseService", "item.getAvailable() + quantity", "item.getAvailable() + quantity * item.getPackSize()"]] },
    { id: "reminder-misses-issued", ...reminder, expect: "conflict", edits: [reminderEdit] },
    { id: "reminder-follows-issued", ...reminder, expect: "no conflict", edits: [reminderEdit, ["DueSweep", "InvoiceStatus.OPEN", "InvoiceStatus.ISSUED"]] },
    { id: "shares-lose-money", ...shares, expect: "conflict", edits: [["SellerPayout", "price * 0.8", "price * 0.75"]] },
    { id: "shares-both-updated", ...shares, expect: "no conflict", edits: [["SellerPayout", "price * 0.8", "price * 0.75"], ["PlatformFee", "price * 0.2", "price * 0.25"]] },
    { id: "heavy-order-pays", ...delivery, expect: "conflict", edits: [["DeliveryFee", `        if (total >= 50) {
            return 0;
        }
        return 5;`, `        if (weight > 20) {
            return 12;
        }
        if (total >= 50) {
            return 0;
        }
        return 5;`]] },
    { id: "heavy-small-order-pays", ...delivery, expect: "no conflict", edits: [["DeliveryFee", `        return 5;`, `        if (weight > 20) {
            return 12;
        }
        return 5;`]] }
];
