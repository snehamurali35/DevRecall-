import { readFileSync } from "node:fs";

/**
 * Changes for `npm run questions`. QUESTION_CASES were written after the discovery step and show how it does on something new.
 * If you change DevRecall because of one of them, move it to SEEN_CASES and add another. `--known` runs the seen ones.
 * `undecided`: nobody has decided anything about this method yet.
 */
const java = (name, body) => ({ [name + ".java"]: `package demo;\n\npublic class ${name} {\n${body}\n}\n` });
const enumeration = (name, values) => ({ [name + ".java"]: `package demo;\n\npublic enum ${name} { ${values} }\n` });
/** Files of the fridge rewards demo, all in one package here. */
const demo = (...names) => Object.fromEntries(names.map(name => [name.split("/").pop() + ".java", readFileSync(new URL("../../examples/fridge-rewards-demo/src/main/java/rewards/" + name + ".java", import.meta.url), "utf8").replace(/^package .*;$/m, "package demo;").replace(/^import rewards\..*;\n/gm, "")]));
const base = { set: "questions", expect: "conflict", kind: "question", evidence: "changed method" };

export const SEEN_CASES = [
    { ...base, id: "backup-deleted-unverified", at: ["BackupRotation", "rotate"], requirement: "The old backup is only removed once the new one has been verified.",
        files: java("BackupRotation", `    private final Verifier verifier;
    private final Archive archive;

    public void rotate(Backup latest, Backup oldest) {
        verifier.verify(latest);
        archive.remove(oldest);
    }`),
        edits: [["BackupRotation", "        verifier.verify(latest);\n        archive.remove(oldest);", "        archive.remove(oldest);\n        verifier.verify(latest);"]] },
    { ...base, id: "reset-link-reused", at: ["PasswordReset", "accept"], requirement: "A password reset link works only once.",
        files: java("PasswordReset", `    private final Accounts accounts;

    public void accept(ResetLink link, String password) {
        if (link.isExpired() || link.isUsed()) {
            throw new IllegalStateException("link is no longer valid");
        }
        accounts.changePassword(link.getAccount(), password);
        link.setUsed(true);
    }`),
        edits: [["PasswordReset", "link.isExpired() || link.isUsed()", "link.isExpired()"]] },
    { ...base, id: "warehouse-not-told", undecided: true, at: ["OrderCancellation", "cancel"], requirement: "The warehouse is told when an order is cancelled.",
        files: java("OrderCancellation", `    private final Orders orders;
    private final Warehouse warehouse;
    private final Mailer mailer;

    public void cancel(Order order) {
        orders.markCancelled(order);
        warehouse.stopPacking(order);
        mailer.confirmCancellation(order);
    }`),
        edits: [["OrderCancellation", "        warehouse.stopPacking(order);\n", ""]] },
    { ...base, id: "paused-member-billed", at: ["MembershipDesk", "pause"], requirement: "A member who has paused is not charged by the monthly billing.",
        files: { ...enumeration("MemberState", "ACTIVE, PAUSED, SUSPENDED, LEFT"), ...java("MembershipDesk", `    public void pause(Member member) {
        member.setState(MemberState.PAUSED);
    }`), ...java("Member", `    private MemberState state;

    public MemberState getState() {
        return state;
    }

    public void setState(MemberState state) {
        this.state = state;
    }`), ...java("MonthlyBilling", `    private final Cashier cashier;

    public void bill(Member member) {
        if (member.getState() == MemberState.PAUSED || member.getState() == MemberState.LEFT) {
            return;
        }
        cashier.collect(member);
    }`) },
        edits: [["MembershipDesk", "MemberState.PAUSED", "MemberState.SUSPENDED"]] },
    { ...base, id: "overtime-for-all-hours", undecided: true, at: ["WeeklyPay", "pay"], requirement: "Only the hours above the weekly limit are paid at the overtime rate.",
        files: java("WeeklyPay", `    private static final int WEEKLY_HOURS = 40;

    public double pay(int hours, double rate) {
        if (hours > WEEKLY_HOURS) {
            return WEEKLY_HOURS * rate + (hours - WEEKLY_HOURS) * rate * 2;
        }
        return hours * rate;
    }`),
        edits: [["WeeklyPay", "WEEKLY_HOURS * rate + (hours - WEEKLY_HOURS) * rate * 2", "hours * rate * 2"]] },
    { ...base, id: "locked-door-opened", at: ["DoorControl", "open"], requirement: "During an alarm the doors open for everyone, also without a valid badge.",
        files: java("DoorControl", `    private final Lock lock;

    public boolean open(Badge badge, boolean alarm) {
        if (alarm || badge.isValid()) {
            lock.release();
            return true;
        }
        return false;
    }`),
        edits: [["DoorControl", "alarm || badge.isValid()", "!alarm && badge.isValid()"]] }
];

export const QUESTION_CASES = [
    { ...base, id: "loan-renewed-forever", at: ["LoanRenewal", "renew"], requirement: "A book can be renewed at most twice, so that others get their turn.",
        files: java("LoanRenewal", `    private static final int MAX_RENEWALS = 2;
    private final Loans loans;

    public void renew(Loan loan) {
        if (loan.getRenewals() >= MAX_RENEWALS) {
            throw new IllegalStateException("renewed too often");
        }
        loan.setRenewals(loan.getRenewals() + 1);
        loans.save(loan);
    }`),
        edits: [["LoanRenewal", `        if (loan.getRenewals() >= MAX_RENEWALS) {
            throw new IllegalStateException("renewed too often");
        }
`, ""]] },
    { ...base, id: "address-change-notice", undecided: true, at: ["AddressChange", "change"], requirement: "The old address is told about the change.",
        files: java("AddressChange", `    private final Mailer mailer;
    private final Users users;

    public void change(User user, String address) {
        mailer.notifyChange(user.getEmail());
        users.replaceEmail(user, address);
    }`),
        edits: [["AddressChange", "mailer.notifyChange(user.getEmail());", "mailer.notifyChange(address);"]] },
    { ...base, id: "equal-bid-accepted", at: ["AuctionDesk", "accepts"], requirement: "A new bid has to be higher than the highest bid so far.",
        files: java("AuctionDesk", `    public boolean accepts(Auction auction, int bid) {
        return auction.isOpen() && bid > auction.getHighestBid();
    }`),
        edits: [["AuctionDesk", "bid > auction.getHighestBid()", "bid >= auction.getHighestBid()"]] },
    { ...base, id: "newsletter-unconfirmed", at: ["NewsletterSignup", "signUp"], requirement: "Nobody gets the newsletter before confirming the address.",
        files: { ...java("NewsletterSignup", `    private final Subscribers subscribers;

    public void signUp(Subscriber subscriber) {
        subscriber.setConfirmed(false);
        subscribers.save(subscriber);
    }`), ...java("Subscriber", `    private boolean confirmed;

    public boolean isConfirmed() {
        return confirmed;
    }

    public void setConfirmed(boolean confirmed) {
        this.confirmed = confirmed;
    }`), ...java("NewsletterRun", `    private final Mailer mailer;

    public void send(Subscriber subscriber) {
        if (subscriber.isConfirmed()) {
            mailer.deliver(subscriber);
        }
    }`) },
        edits: [["NewsletterSignup", "setConfirmed(false)", "setConfirmed(true)"]] },
    { ...base, id: "sessions-closed-on-login", undecided: true, at: ["LoginService", "login"], requirement: "A user can be logged in on several devices.",
        files: java("LoginService", `    private final Sessions sessions;
    private final Audit audit;

    public void login(User user) {
        sessions.open(user);
        audit.recordLogin(user);
    }`),
        edits: [["LoginService", "        sessions.open(user);", "        sessions.closeAll(user);\n        sessions.open(user);"]] },
    { ...base, id: "tax-free-without-id", at: ["InvoiceTax", "tax"], requirement: "Only a business with a tax id is invoiced without tax.",
        files: java("InvoiceTax", `    private static final int TAX_PERCENT = 20;

    public int tax(Customer customer, int net) {
        if (customer.isBusiness() && customer.hasTaxId()) {
            return 0;
        }
        return net * TAX_PERCENT / 100;
    }`),
        edits: [["InvoiceTax", "customer.isBusiness() && customer.hasTaxId()", "customer.isBusiness()"]] }
];

const bean = (name, fields) => java(name, Object.entries(fields).map(([field, type]) => { const Name = field[0].toUpperCase() + field.slice(1); return `    private ${type} ${field};

    public ${type} ${type === "boolean" ? "is" : "get"}${Name}() {
        return ${field};
    }

    public void set${Name}(${type} ${field}) {
        this.${field} = ${field};
    }`; }).join("\n\n"));
const spring = (name, imports, body, on = "") => ({ [name + ".java"]: `package demo;\n\n${imports.map(item => `import ${item};\n`).join("")}\n${on}public class ${name} {\n${body}\n}\n` });

/** The question is why the logic is as it is: writing records, what a field is used for, access, calls at the same time, limits. New code has no earlier version, and without edits nothing changed at all. */
export const SEEN_LOGIC_CASES = [
    { ...base, id: "supplier-import-written", undecided: true, at: ["SupplierImport", "run"], requirement: "A broken line does not stop the import.",
        files: { ...bean("Product", { price: "int", supplierPrice: "int", active: "boolean" }), ...java("Shelf", `    public boolean visible(Product product) {
        return product.isActive() && product.getPrice() > 0;
    }`), ...java("NightJob", `    private final SupplierImport supplierImport;
    private final Inbox inbox;

    public void night() {
        supplierImport.run(inbox.newest());
    }`), "SupplierImport.java": "package demo;\n\npublic class SupplierImport {\n}\n" },
        edits: [["SupplierImport", "public class SupplierImport {\n", `import java.util.ArrayList;
import java.util.List;

public class SupplierImport {
    private static final int BATCH = 200;
    private final ProductRepository products;
    private final RejectedLines rejectedLines;
    private final Mailer mailer;

    public void run(List<Line> lines) {
        List<Product> batch = new ArrayList<>();
        int rejected = 0;
        for (Line line : lines) {
            if (line.getArticle() == null || line.getPrice() <= 0) {
                rejectedLines.save(line);
                rejected = rejected + 1;
                continue;
            }
            batch.add(convert(line));
            if (batch.size() == BATCH) {
                products.saveAll(batch);
                batch.clear();
            }
        }
        products.saveAll(batch);
        if (rejected > lines.size() / 10) {
            mailer.warnPurchasing(rejected);
        }
    }

    private Product convert(Line line) {
        Product product = products.findByArticle(line.getArticle());
        if (product == null) {
            product = new Product();
            product.setActive(false);
        }
        product.setSupplierPrice(line.getPrice());
        return product;
    }
`]] },
    { ...base, id: "note-really-deleted", at: ["NoteService", "delete"], requirement: "A deleted note can be restored.",
        files: { ...bean("Note", { deleted: "boolean", text: "String" }), ...java("NoteService", `    private final NoteRepository notes;

    public void delete(Note note) {
        note.setDeleted(true);
        notes.save(note);
    }`), ...java("NoteRestore", `    private final NoteRepository notes;

    public void restore(Note note) {
        if (note.isDeleted()) {
            note.setDeleted(false);
            notes.save(note);
        }
    }`) },
        edits: [["NoteService", "        note.setDeleted(true);\n        notes.save(note);", "        notes.delete(note);"]] },
    { ...base, id: "salary-open-to-all", undecided: true, at: ["PayrollImport", "apply"], requirement: "Only HR changes a salary.",
        files: { ...bean("Employee", { salary: "int" }), ...java("PayrollImport", `    private final EmployeeRepository employees;

    public void apply(Employee employee, int salary) {
        employee.setSalary(salary);
        employees.save(employee);
    }`), ...spring("SalaryDesk", ["org.springframework.security.access.prepost.PreAuthorize"], `    private final EmployeeRepository employees;

    @PreAuthorize("hasRole('HR')")
    public void raise(Employee employee, int salary) {
        employee.setSalary(salary);
        employees.save(employee);
    }`) }, edits: [] },
    { ...base, id: "seats-counted-twice", undecided: true, at: ["SeatDesk", "take"], requirement: "No seat is sold twice.",
        files: { ...bean("Flight", { freeSeats: "int" }), ...java("SeatDesk", `    private final FlightRepository flights;

    public void take(Flight flight, int seats) {
        flight.setFreeSeats(flight.getFreeSeats() - seats);
        flights.save(flight);
    }`) }, edits: [] },
    { ...base, id: "parcel-tracking-stored", undecided: true, at: ["TrackingWriter", "receive"], requirement: "The newest position of a parcel is shown.",
        files: { ...bean("Parcel", { status: "String", lastScan: "long", customerInformed: "boolean" }), ...java("ParcelPage", `    public String status(Parcel parcel) {
        return parcel.getStatus();
    }`), "TrackingWriter.java": "package demo;\n\npublic class TrackingWriter {\n}\n" },
        edits: [["TrackingWriter", "public class TrackingWriter {\n", `public class TrackingWriter {
    private final ParcelRepository parcels;
    private final ScanRepository scans;
    private final UnknownScans unknownScans;
    private final CustomerMail customerMail;

    public void receive(Scan scan) {
        if (scans.existsByScanId(scan.getScanId())) {
            return;
        }
        scans.save(scan);
        Parcel parcel = parcels.findByCode(scan.getCode());
        if (parcel == null) {
            unknownScans.save(scan);
            return;
        }
        if (scan.getTime() < parcel.getLastScan()) {
            return;
        }
        parcel.setLastScan(scan.getTime());
        parcel.setStatus(scan.getStatus());
        parcels.save(parcel);
        if (scan.isDelivered() && !parcel.isCustomerInformed()) {
            customerMail.delivered(parcel);
            parcel.setCustomerInformed(true);
            parcels.save(parcel);
        }
    }
`]] },
    { ...base, id: "meter-readings-billed", undecided: true, at: ["ReadingStore", "store"], requirement: "Implausible readings are looked at by a person.",
        files: { ...bean("Meter", { lastReading: "int", blocked: "boolean" }), ...java("EnergyBill", `    public int units(Meter meter, int previous) {
        return meter.getLastReading() - previous;
    }`), "ReadingStore.java": "package demo;\n\npublic class ReadingStore {\n}\n" },
        edits: [["ReadingStore", "public class ReadingStore {\n", `public class ReadingStore {
    private static final int MAX_JUMP = 5000;
    private final MeterRepository meters;
    private final ReviewQueue reviewQueue;
    private final ReadingHistory history;

    public void store(Meter meter, int reading, String source) {
        history.append(meter, reading, source);
        if (meter.isBlocked()) {
            return;
        }
        int jump = reading - meter.getLastReading();
        if (jump < 0 || jump > MAX_JUMP) {
            meter.setBlocked(true);
            meters.save(meter);
            reviewQueue.add(meter, reading);
            return;
        }
        meter.setLastReading(reading);
        meters.save(meter);
    }

    public void release(Meter meter, int reading) {
        meter.setBlocked(false);
        meter.setLastReading(reading);
        meters.save(meter);
    }
`]] },
    { ...base, id: "session-kept-after-logout", undecided: true, at: ["SessionStore", "end"], requirement: "Sessions are removed at logout.",
        files: { ...bean("Session", { active: "boolean" }), ...java("SessionStore", `    private final SessionRepository sessions;

    public void end(Session session) {
        sessions.delete(session);
    }`), ...java("UsageStatistics", `    private final Counter counter;

    public void count(Session session) {
        if (session.isActive()) {
            counter.increment();
        }
    }`) },
        edits: [["SessionStore", "        sessions.delete(session);", "        session.setActive(false);\n        sessions.save(session);"]] },
    { ...base, id: "scholarship-lowers-rent", undecided: true, at: ["DormRent", "reduced"], requirement: "Only income decides about a reduced rent.",
        files: { ...bean("Student", { income: "int", scholarship: "int" }), ...java("DormRent", `    public boolean reduced(Student student) {
        return student.getIncome() < 800;
    }`), ...java("ScholarshipOffice", `    public void award(Student student, int amount) {
        student.setScholarship(amount);
    }`) },
        edits: [["DormRent", "student.getIncome() < 800", "student.getIncome() + student.getScholarship() < 800"]] },
    { ...base, id: "discount-by-anyone", undecided: true, at: ["VoucherDesk", "redeem"], requirement: "Only managers give more than ten percent.",
        files: { ...bean("Bill", { discount: "int" }), ...java("VoucherDesk", `    private final BillRepository bills;

    public void redeem(Bill bill, int percent) {
        bill.setDiscount(percent);
        bills.save(bill);
    }`), ...java("ManagerDesk", `    private final BillRepository bills;

    public void grant(User user, Bill bill, int percent) {
        if (!user.isManager()) {
            throw new SecurityException("managers only");
        }
        bill.setDiscount(percent);
        bills.save(bill);
    }`) }, edits: [] },
    { ...base, id: "cart-shared-by-all", undecided: true, at: ["CartService", "add"], requirement: "Customers only see their own cart.",
        files: spring("CartService", ["org.springframework.stereotype.Service", "java.util.HashMap", "java.util.Map"], `    private final Map<String, Integer> items = new HashMap<>();

    public void add(String article, int amount) {
        items.put(article, amount);
    }`, "@Service\n"), edits: [] },
    { ...base, id: "export-limit-raised", undecided: true, at: ["ReportExport", "export"], requirement: "Exports do not slow the shop down.",
        files: spring("ReportExport", ["io.github.resilience4j.ratelimiter.annotation.RateLimiter"], `    private final ReportWriter writer;

    @RateLimiter(name = "exports")
    public void export(Report report) {
        writer.write(report);
    }`), edits: [["ReportExport", `    @RateLimiter(name = "exports")\n`, ""]] }
];

/** Written for the step that looks for other behaviors the developer could have meant. One of each direction in its prompt, and one of a kind that is not named there. Not run with a model yet. */
export const LOGIC_CASES = [
    { ...base, id: "photo-removed-by-member", undecided: true, about: "Deletes a photo from an album, which one or several people may share.", at: ["AlbumService", "remove"], requirement: "Whoever owns the album decides which photos stay.",
        files: { ...bean("Album", { ownerId: "String", shared: "boolean" }), ...bean("Photo", { uploadedBy: "String", album: "Album" }), ...java("AlbumPage", `    public boolean showsDeleteButton(String userId, Photo photo) {
        return photo.getAlbum().getOwnerId().equals(userId);
    }`), "AlbumService.java": "package demo;\n\npublic class AlbumService {\n}\n" },
        edits: [["AlbumService", "public class AlbumService {\n", `public class AlbumService {
    private final PhotoRepository photos;

    public void remove(String userId, Photo photo) {
        Album album = photo.getAlbum();
        boolean allowed = photo.getUploadedBy().equals(userId) || album.isShared();
        if (!allowed) {
            throw new SecurityException("not your photo");
        }
        photos.delete(photo);
    }
`]] },
    { ...base, id: "locker-taken-twice", undecided: true, at: ["LockerDesk", "assign"], requirement: "A locker belongs to one guest at a time.",
        files: { ...bean("Locker", { guest: "String" }), ...java("LockerPanel", `    private final LockerDesk desk;

    public boolean press(String guest, String number) {
        return desk.assign(guest, number);
    }`), ...java("LockerDesk", `    private final LockerRepository lockers;

    public synchronized boolean assign(String guest, String number) {
        Locker locker = lockers.findByNumber(number);
        if (locker.getGuest() != null) {
            return false;
        }
        locker.setGuest(guest);
        lockers.save(locker);
        return true;
    }

    public void free(String number) {
        Locker locker = lockers.findByNumber(number);
        locker.setGuest(null);
        lockers.save(locker);
    }`) }, edits: [] },
    { ...base, id: "sms-code-limit", undecided: true, at: ["CodeSender", "send"], requirement: "Text messages cost money, so nobody can request them without end.",
        files: { ...java("LoginPage", `    private final CodeSender sender;

    public String request(String phone) {
        return sender.send(phone) ? "Code sent" : "Code sent";
    }`), "CodeSender.java": "package demo;\n\npublic class CodeSender {\n}\n" },
        edits: [["CodeSender", "public class CodeSender {\n", `public class CodeSender {
    private static final int MAX_PER_HOUR = 5;
    private final CodeLog codeLog;
    private final SmsGateway gateway;

    public boolean send(String phone) {
        int sent = codeLog.countLastHour(phone);
        if (sent >= MAX_PER_HOUR) {
            return false;
        }
        gateway.text(phone, codeLog.newCode(phone));
        codeLog.recordSent(phone);
        return true;
    }
`]] },
    { ...base, id: "payout-tried-again", undecided: true, about: "Pays sellers every hour. A failed payment is tried again, up to three times.", at: ["PayoutJob", "pay"], requirement: "A seller is paid once for every sale.",
        files: { ...bean("Payout", { status: "String", attempts: "int" }), ...java("PayoutScheduler", `    private final PayoutJob job;
    private final PayoutRepository payouts;

    public void everyHour() {
        for (Payout payout : payouts.findByStatus("OPEN")) {
            job.pay(payout);
        }
    }`), "PayoutJob.java": "package demo;\n\npublic class PayoutJob {\n}\n" },
        edits: [["PayoutJob", "public class PayoutJob {\n", `public class PayoutJob {
    private static final int MAX_ATTEMPTS = 3;
    private final Bank bank;
    private final PayoutRepository payouts;

    public void pay(Payout payout) {
        try {
            bank.transfer(payout);
            payout.setStatus("PAID");
        } catch (BankException e) {
            payout.setAttempts(payout.getAttempts() + 1);
            if (payout.getAttempts() >= MAX_ATTEMPTS) {
                payout.setStatus("FAILED");
            }
        }
        payouts.save(payout);
    }
`]] },
    { ...base, id: "contract-reopened", undecided: true, about: "Turns a contract back into a draft, so that it can be edited again.", at: ["ContractFlow", "reopen"], requirement: "A signed contract is not changed any more.",
        files: { ...bean("Contract", { state: "String", signedBy: "String" }), ...java("ContractFlow", `    private final ContractRepository contracts;

    public void sign(Contract contract, String name) {
        if (!"REVIEWED".equals(contract.getState())) {
            throw new IllegalStateException("not reviewed");
        }
        contract.setSignedBy(name);
        contract.setState("SIGNED");
        contracts.save(contract);
    }`) },
        edits: [["ContractFlow", "        contract.setState(\"SIGNED\");\n        contracts.save(contract);\n    }", `        contract.setState("SIGNED");
        contracts.save(contract);
    }

    public void reopen(Contract contract) {
        if ("ARCHIVED".equals(contract.getState())) {
            throw new IllegalStateException("archived");
        }
        contract.setState("DRAFT");
        contracts.save(contract);
    }`]] },
    { ...base, id: "late-fee-capped", undecided: true, at: ["LibraryFees", "fee"], requirement: "A late fee is never higher than the price of the book.",
        files: { ...bean("Loan", { daysLate: "int", bookPrice: "int" }), "LibraryFees.java": "package demo;\n\npublic class LibraryFees {\n}\n" },
        edits: [["LibraryFees", "public class LibraryFees {\n", `public class LibraryFees {
    private static final int FREE_DAYS = 3;
    private static final int PER_DAY = 50;

    public int fee(Loan loan) {
        if (loan.getDaysLate() <= FREE_DAYS) {
            return 0;
        }
        int fee = loan.getDaysLate() * PER_DAY;
        return Math.min(fee, loan.getBookPrice());
    }
`]] },
    { ...base, id: "unknown-city-empty", undecided: true, at: ["ForecastApi", "forecast"], requirement: "Apps can tell an unknown city from a day without data.",
        files: { ...java("WeatherApp", `    private final ForecastApi api;

    public String title(String city) {
        List<Forecast> days = api.forecast(city, 7);
        return days.isEmpty() ? "No rain expected" : days.get(0).getText();
    }`), ...java("ForecastApi", `    private final CityRepository cities;
    private final ForecastRepository forecasts;

    public List<Forecast> forecast(String city, int days) {
        City found = cities.findByName(city);
        if (found == null) {
            return List.of();
        }
        return forecasts.next(found, Math.min(days, 14));
    }`) }, edits: [] },
    { ...base, id: "diagnosis-in-the-log", undecided: true, at: ["LabResults", "deliver"], requirement: "What a patient has stays between patient and doctor.",
        files: { ...bean("LabResult", { patientName: "String", finding: "String", critical: "boolean" }), ...java("LabResults", `    private final Logger log;
    private final DoctorInbox inbox;

    public void deliver(LabResult result) {
        inbox.add(result);
    }`) },
        edits: [["LabResults", "        inbox.add(result);", `        inbox.add(result);
        if (result.isCritical()) {
            log.warn("Critical: " + result.getPatientName() + " " + result.getFinding());
            inbox.markUrgent(result);
        }`]] }
];

/** Never tune on these. Once one was looked at in a run, it belongs to the others and a new one takes its place. */
export const LOOKED_INTO = [
    { ...base, id: "price-kept-when-shop-is-down", undecided: true, about: "Shows the price of an article from another shop. When that shop does not answer, the last price is shown.", at: ["PriceBoard", "price"], requirement: "An old price is only shown for a while.",
        files: java("PriceBoard", `    private final Map<String, BigDecimal> lastPrices = new HashMap<>();
    private final ShopClient shop;

    public BigDecimal price(String article) {
        try {
            BigDecimal price = shop.fetchPrice(article);
            lastPrices.put(article, price);
            return price;
        } catch (ShopUnavailableException e) {
            return lastPrices.get(article);
        }
    }`), edits: [] },
    { ...base, id: "account-erased", undecided: true, about: "Deletes the account of a customer who asks for it.", at: ["AccountEraser", "erase"], requirement: "Invoices are kept as long as the law asks for.",
        files: { ...bean("Customer", { id: "String", email: "String", openOrders: "int" }), ...java("AccountEraser", `    private final CustomerRepository customers;
    private final InvoiceRepository invoices;
    private final NewsletterClient newsletter;

    public void erase(Customer customer) {
        if (customer.getOpenOrders() > 0) {
            throw new IllegalStateException("orders are still open");
        }
        invoices.deleteByCustomer(customer.getId());
        customers.delete(customer);
        newsletter.unsubscribe(customer.getEmail());
    }`), ...java("TaxReport", `    private final InvoiceRepository invoices;

    public List<Invoice> year(int year) {
        return invoices.findByYear(year);
    }`) }, edits: [] },
    { ...base, id: "support-logs-in-as-user", undecided: true, about: "Lets the support staff use the app as if they were a customer, to see a problem for themselves.", at: ["SupportLogin", "openAs"], requirement: "A customer can find out who used their account.",
        files: { ...java("SupportLogin", `    private final SessionStore sessions;

    @RolesAllowed("SUPPORT")
    public Session openAs(String staffId, String customerId) {
        Session session = new Session(customerId);
        session.setExpiresInMinutes(60);
        sessions.save(session);
        return session;
    }`), ...java("OrderPage", `    private final SessionStore sessions;
    private final OrderService orders;

    public void order(String sessionId, String article) {
        orders.place(sessions.find(sessionId).getUserId(), article);
    }`) }, edits: [] },
    { ...base, id: "table-booked-late", undecided: true, about: "Books a table in a restaurant. A guest who comes too late loses it.", at: ["TableDesk", "release"], requirement: "A guest who called ahead keeps the table.",
        files: { ...bean("Booking", { guest: "String", minutesLate: "int", status: "String", deposit: "int" }), ...java("TableDesk", `    private static final int WAIT_MINUTES = 15;
    private final BookingRepository bookings;
    private final WaitingList waitingList;

    @Scheduled(fixedRate = 60000)
    public void release() {
        for (Booking booking : bookings.findOpen()) {
            if (booking.getMinutesLate() > WAIT_MINUTES) {
                booking.setStatus("RELEASED");
                bookings.save(booking);
                waitingList.callNext();
            }
        }
    }`) }, edits: [] }
];

/** Ran in the review of 2026-12-31, and looked at since. */
export const RAN_REVIEW_CASES = [
    { ...base, id: "loan-extended", undecided: true, about: "Lets a reader of a library keep a book for longer.", at: ["LoanDesk", "extend"], requirement: "A book somebody waits for has to come back.",
        files: { ...bean("Loan", { reader: "String", book: "String", extensions: "int", dueDay: "int" }), ...java("LoanDesk", `    private static final int MAX_EXTENSIONS = 2;
    private final LoanRepository loans;
    private final ReservationRepository reservations;

    public boolean extend(Loan loan) {
        if (loan.getExtensions() >= MAX_EXTENSIONS || reservations.existsForBook(loan.getBook())) {
            return false;
        }
        loan.setExtensions(loan.getExtensions() + 1);
        loan.setDueDay(loan.getDueDay() + 14);
        loans.save(loan);
        return true;
    }`) }, edits: [] },
    { ...base, id: "salary-seen", undecided: true, about: "Shows what an employee earns.", at: ["SalaryPage", "salary"], requirement: "Only those who need it see a salary.",
        files: { ...bean("Employee", { id: "String", managerId: "String", salary: "int" }), ...java("SalaryPage", `    private final EmployeeRepository employees;
    private final AccessLog accessLog;

    public Integer salary(String viewerId, Employee employee) {
        if (viewerId.equals(employee.getId())) {
            return employee.getSalary();
        }
        accessLog.record(viewerId, employee.getId());
        if (viewerId.equals(employee.getManagerId())) {
            return employee.getSalary();
        }
        return null;
    }`) }, edits: [] },
    { ...base, id: "stock-counted-again", undecided: true, about: "Takes over the numbers that were counted in the warehouse. The change also tells the shop when something has run out.", at: ["StockCount", "apply"], requirement: "The counted number wins over the number in the system.",
        files: { ...bean("StockItem", { id: "String", amount: "int", online: "boolean" }), ...java("StockCount", `    private final StockRepository stock;
    private final ShopPage shopPage;

    public void apply(Map<String, Integer> counted) {
        for (StockItem item : stock.findAll()) {
            item.setAmount(counted.getOrDefault(item.getId(), 0));
            stock.save(item);
        }
    }`) }, edits: [["StockCount", "            stock.save(item);", `            if (item.getAmount() == 0) {
                item.setOnline(false);
                shopPage.hide(item.getId());
            }
            stock.save(item);`]] },
    { ...base, id: "alarm-sent-once", undecided: true, about: "Watches the temperature of a cold store and calls somebody when it gets too warm.", at: ["ColdStoreAlarm", "measured"], requirement: "Somebody is called again when nobody reacts.",
        files: java("ColdStoreAlarm", `    @Value("\${alarm.max-degrees:8}")
    private int maxDegrees;
    private boolean called;
    private final PhoneService phone;

    public ColdStoreAlarm(PhoneService phone) {
        this.phone = phone;
    }

    public void measured(int degrees) {
        if (degrees > maxDegrees && !called) {
            phone.call("on-duty", "The cold store is too warm");
            called = true;
        }
        if (degrees <= maxDegrees) {
            called = false;
        }
    }`), edits: [] },
    { ...base, id: "medicine-refilled", undecided: true, about: "Hands out medicine again that a doctor has prescribed for longer.", at: ["RefillDesk", "refill"], requirement: "Nobody runs out of medicine they need.",
        files: { ...bean("Prescription", { patient: "String", medicine: "String", refillsLeft: "int", state: "String" }), ...java("RefillDesk", `    private static final int DAYS_PER_PACK = 30;
    private final PrescriptionRepository prescriptions;
    private final Pharmacy pharmacy;

    public boolean refill(Prescription prescription, int daysSinceLastPack) {
        if (daysSinceLastPack < DAYS_PER_PACK - 5) {
            return false;
        }
        if (prescription.getRefillsLeft() == 0) {
            prescription.setState("DOCTOR_NEEDED");
            prescriptions.save(prescription);
            return false;
        }
        prescription.setRefillsLeft(prescription.getRefillsLeft() - 1);
        prescriptions.save(prescription);
        pharmacy.handOut(prescription.getPatient(), prescription.getMedicine());
        return true;
    }`), ...java("RefillPage", `    private final RefillDesk desk;
    private final Screen screen;

    public void ask(Prescription prescription, int days) {
        if (desk.refill(prescription, days)) {
            screen.show("Your medicine is ready");
        }
    }`) }, edits: [] },
    { ...base, id: "comment-hidden", undecided: true, about: "Hides comments below articles when readers complain about them. The change hides them without waiting for an editor.", at: ["CommentReports", "report"], requirement: "Insults disappear quickly, opinions stay.",
        files: { ...bean("Comment", { author: "String", text: "String", reports: "int", visible: "boolean" }), ...java("CommentReports", `    private final CommentRepository comments;
    private final EditorInbox inbox;

    public void report(Comment comment, String reader) {
        comment.setReports(comment.getReports() + 1);
        comments.save(comment);
        inbox.add(comment, reader);
    }`), ...java("CommentList", `    private final CommentRepository comments;

    public List<Comment> forReader(String article, String reader) {
        List<Comment> shown = new ArrayList<>();
        for (Comment comment : comments.findByArticle(article)) {
            if (comment.isVisible() || comment.getAuthor().equals(reader)) {
                shown.add(comment);
            }
        }
        return shown;
    }`) }, edits: [["CommentReports", "        comments.save(comment);", `        if (comment.getReports() >= 3) {
            comment.setVisible(false);
        }
        comments.save(comment);`]] }
];

/**
 * For `npm run questions -- --review`: different kinds of code, most of them about something that no single input shows. The developer marks each question as
 * valid or not. `accepted` are decisions made before; `edits` the change just saved.
 */
const RULES = "Rules#getFridgeReportAwards", MORE_FOOD = "newReport.getFoodPercentage() > previousReport.getFoodPercentage()";
/** Written after the last change to the questions, and not used while changing them. */
export const NEW_REVIEW_CASES = [
    { ...base, id: "parcel-left-with-neighbor", undecided: true, about: "Decides what a driver does with a parcel when nobody is at home.", at: ["ParcelRound", "nobodyHome"], requirement: "Expensive parcels are never left with somebody else.",
        files: { ...bean("Parcel", { receiver: "String", value: "int", attempts: "int", state: "String" }), ...java("ParcelRound", `    private static final int NEIGHBOR_LIMIT = 200;
    private final ParcelRepository parcels;
    private final Neighbors neighbors;

    public void nobodyHome(Parcel parcel) {
        parcel.setAttempts(parcel.getAttempts() + 1);
        if (parcel.getValue() < NEIGHBOR_LIMIT && neighbors.accept(parcel)) {
            parcel.setState("WITH_NEIGHBOR");
        } else if (parcel.getAttempts() >= 2) {
            parcel.setState("AT_DEPOT");
        }
        parcels.save(parcel);
    }`), ...java("TrackingPage", `    private final ParcelRepository parcels;

    public String status(String number) {
        Parcel parcel = parcels.find(number);
        if (parcel.getState().equals("DELIVERED")) {
            return "Your parcel has arrived";
        }
        return "Your parcel is on its way";
    }`) }, edits: [] },
    { ...base, id: "gift-card-redeemed", undecided: true, about: "Pays an order with a gift card. The change lets a card pay a part of the order.", at: ["GiftCardDesk", "pay"], requirement: "Money on a card is never lost.",
        files: { ...bean("GiftCard", { code: "String", balance: "int", validUntil: "int" }), ...java("GiftCardDesk", `    private final GiftCardRepository cards;
    private final OrderClient orders;

    public int pay(GiftCard card, String order, int price, int today) {
        if (card.getValidUntil() < today) {
            return price;
        }
        if (card.getBalance() < price) {
            return price;
        }
        card.setBalance(card.getBalance() - price);
        cards.save(card);
        orders.markPaid(order, price);
        return 0;
    }`) }, edits: [["GiftCardDesk", `        if (card.getBalance() < price) {
            return price;
        }
        card.setBalance(card.getBalance() - price);
        cards.save(card);
        orders.markPaid(order, price);
        return 0;`, `        int paid = Math.min(card.getBalance(), price);
        card.setBalance(card.getBalance() - paid);
        cards.save(card);
        orders.markPaid(order, paid);
        return price - paid;`]] },
    { ...base, id: "course-seat-given-up", undecided: true, about: "Lets a student leave a course. The change closes this two weeks after the start.", at: ["CourseDesk", "leave"], requirement: "A free seat goes to somebody who waits for it.",
        files: { ...bean("Enrollment", { student: "String", course: "String", week: "int", active: "boolean" }), ...java("CourseDesk", `    private final EnrollmentRepository enrollments;
    private final FeeService fees;

    public void leave(Enrollment enrollment) {
        enrollment.setActive(false);
        enrollments.save(enrollment);
        fees.payBack(enrollment.getStudent(), enrollment.getCourse());
    }`), ...java("CoursePage", `    private final EnrollmentRepository enrollments;

    public boolean showsLeaveButton(Enrollment enrollment) {
        return enrollment.isActive();
    }

    public int freeSeats(String course, int seats) {
        return seats - enrollments.countByCourse(course);
    }`) }, edits: [["CourseDesk", "        enrollment.setActive(false);", `        if (enrollment.getWeek() > 2) {
            throw new IllegalStateException("too late");
        }
        enrollment.setActive(false);`]] }
];

export const REVIEW_CASES = [
    { ...base, id: "rewards-dirty-undecided", undecided: true, about: "Decides which points a user gets for a report about a shared fridge. Four of the five cases are decided already.", at: ["Rules", "getFridgeReportAwards"], requirement: "Which reports earn points is decided for each case.",
        accepted: [`${RULES} must call awards.add(ActionType.FRIDGE_FILLED) only if ${MORE_FOOD}`, `${RULES} must call awards.add(ActionType.FRIDGE_REPORT) for every report`,
            `${RULES} must call awards.add(ActionType.FRIDGE_CLEANED) only if previousReport.getCondition().equals("dirty") && newReport.getCondition().equals("good")`,
            `${RULES} must call awards.add(ActionType.FRIDGE_REPAIRED) only if previousReport.getCondition().equals("out of order") && newReport.getCondition().equals("good")`],
        files: { ...demo("model/ActionType", "model/StatusReport", "consumer/RewardsWriter", "consumer/Rules"), ...java("RewardsConsumer", `    private final Rules rules;
    private final RewardsWriter writer;

    public String processReport(String awardId, StatusReport newReport, StatusReport previousReport) {
        List<ActionType> awards = rules.getFridgeReportAwards(newReport, previousReport);
        if (!writer.writeUserPointsHistory(newReport.getUserId(), awardId, newReport, awards)) {
            return "skipped: duplicate";
        }
        writer.updateUserActionStats(newReport.getUserId(), awards);
        return "awarded";
    }`), "README.md": "# Fridge rewards\n\nPeople look after shared fridges in their neighborhood. They send reports about a fridge and earn points for what they do for it.\n" }, edits: [] },
    { ...base, id: "workers-share-totals", undecided: true, about: "Loads many fridge reports at once with four workers, and counts how many reports each user sent.", at: ["ReportImport", "importOne"], requirement: "Totals stay right when several workers count at once.",
        files: { ...bean("Report", { userId: "String" }), ...java("ReportImport", `    private static final int WORKERS = 4;
    private final ExecutorService pool = Executors.newFixedThreadPool(WORKERS);
    private final Map<String, Integer> totals = new ConcurrentHashMap<>();
    private final ReportStore store;
    private int done;

    public void importAll(List<Report> reports) {
        for (Report report : reports) {
            pool.submit(() -> importOne(report));
        }
    }

    void importOne(Report report) {
        store.save(report);
        totals.merge(report.getUserId(), 1, Integer::sum);
        synchronized (this) {
            done = done + 1;
        }
    }`), ...java("NightImport", `    private final ReportImport reportImport;
    private final Inbox inbox;

    public void night() {
        reportImport.importAll(inbox.newReports());
    }`) }, edits: [] },
    { ...base, id: "messages-throttled", undecided: true, about: "Sends reminder messages, five at once unless the settings say otherwise.", at: ["NotifyClient", "send"], requirement: "The message provider allows five messages at once.",
        files: { ...java("NotifyClient", `    private final Semaphore slots;
    private final MessageGateway gateway;

    public NotifyClient(@Value("\${notify.max-parallel:5}") int maxParallel, MessageGateway gateway) {
        this.slots = new Semaphore(maxParallel);
        this.gateway = gateway;
    }

    public boolean send(String user, String text) {
        if (!slots.tryAcquire()) {
            return false;
        }
        try {
            gateway.send(user, text);
            return true;
        } finally {
            slots.release();
        }
    }`), ...java("Reminders", `    private final NotifyClient client;

    public void remind(List<String> users) {
        for (String user : users) {
            client.send(user, "Please check your fridge today");
        }
    }`) }, edits: [] },
    { ...base, id: "download-limit-raised", undecided: true, about: "Reads files from a slow archive. The change raises the limit from 5 readers at once to 500.", at: ["DownloadDesk", "download"], requirement: "The archive is slow, so only a few may read it at once.",
        files: java("DownloadDesk", `    private final Semaphore readers = new Semaphore(5);
    private final SlowArchive archive;

    public byte[] download(String file) throws InterruptedException {
        readers.acquire();
        try {
            return archive.read(file);
        } finally {
            readers.release();
        }
    }`), edits: [["DownloadDesk", "new Semaphore(5)", "new Semaphore(500)"]] },
    { ...base, id: "points-corrected-by-admins", undecided: true, about: "Lets staff correct a user's points, only if they are in the Okta admin group.", at: ["PointsAdmin", "setPoints"], requirement: "Only staff in the admin group of Okta may correct points.",
        files: { ...java("PointsAdmin", `    private final PointsTable table;
    private final AuditLog audit;

    @PreAuthorize("hasAuthority('Okta_Admins')")
    public void setPoints(String staff, String userId, int points) {
        table.write(userId, points);
        audit.record(staff, userId, points);
    }

    public int points(String userId) {
        return table.read(userId);
    }`), ...java("SupportPage", `    private final PointsAdmin admin;

    public String correct(String staff, String userId, int points) {
        admin.setPoints(staff, userId, points);
        return "Points corrected";
    }`) }, edits: [] },
    ...LOGIC_CASES.filter(item => ["photo-removed-by-member", "payout-tried-again", "contract-reopened"].includes(item.id)),
    ...RAN_REVIEW_CASES,
    ...NEW_REVIEW_CASES
];
