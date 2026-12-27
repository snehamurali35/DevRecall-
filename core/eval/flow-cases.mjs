const java=(n,b,x="")=>({[n+".java"]:`package demo;\n\n${x}public class ${n} {\n${b}\n}\n`});
const enm=(n,v)=>({[n+".java"]:`package demo;\n\npublic enum ${n} { ${v} }\n`});
const bean=(n,...f)=>java(n,f.map(([t,p])=>{const C=p[0].toUpperCase()+p.slice(1);return `    private ${t} ${p};\n    public ${t} ${t==="boolean"?"is":"get"}${C}() { return ${p}; }\n    public void set${C}(${t} ${p}) { this.${p} = ${p}; }`}).join("\n"));
/**
 * A change against one of several decisions on the same code, for many kinds of rules. `edits` is the change, `alt` the first version
 * written in another way, and `head` what the warning says. Rules: 1 is broken by the change, 0 is not and must not be reviewed,
 * null is not broken either, but its words do not show that, so the model has to look.
 */
export const FLOW_CASES=[
{id:"status",head:'checks "order.getStatus() == OrderStatus.CANCELLED" instead of "order.getStatus() != OrderStatus.PAID"',files:{...enm("OrderStatus","NEW, PAID, SHIPPED, CANCELLED"),...bean("Order",["OrderStatus","status"]),...java("ShippingService",`    private final Carrier carrier;

    public void ship(Order order) {
        if (order.getStatus() != OrderStatus.PAID) {
            return;
        }
        carrier.dispatch(order);
        order.setStatus(OrderStatus.SHIPPED);
    }`)},edits:[["ShippingService","order.getStatus() != OrderStatus.PAID","order.getStatus() == OrderStatus.CANCELLED"]],
 alt:[["ShippingService",`        if (order.getStatus() != OrderStatus.PAID) {
            return;
        }
        carrier.dispatch(order);
        order.setStatus(OrderStatus.SHIPPED);`,`        if (order.getStatus() == OrderStatus.PAID) {
            carrier.dispatch(order);
            order.setStatus(OrderStatus.SHIPPED);
        }`]],
 rules:[["ShippingService#ship","ShippingService#ship must call carrier.dispatch(order) only if order.getStatus() == OrderStatus.PAID, so that nobody gets goods for free.",1],["ShippingService#ship","ShippingService#ship must call carrier.dispatch(order) before order.setStatus(OrderStatus.SHIPPED). Reason: The status is only right once the parcel is handed over.",0],["ShippingService#ship","Customers get goods only after paying.",1],["ShippingService#ship","ShippingService#ship must return without calling carrier.dispatch if the order is new. Reason: New orders are not paid.",1]]},
{id:"role",head:'no longer checks "!user.hasRole("ADMIN")"',files:{...java("ReportService",`    private final Reports reports;
    private final Audit audit;

    public void delete(User user, Report report) {
        if (!user.hasRole("ADMIN")) {
            throw new AccessDeniedException("admins only");
        }
        reports.delete(report);
        audit.record(user, report);
    }`)},edits:[["ReportService",`        if (!user.hasRole("ADMIN")) {
            throw new AccessDeniedException("admins only");
        }
`,""]],rules:[["ReportService#delete",'ReportService#delete must throw AccessDeniedException if user.hasRole("ADMIN") is false, so that only administrators remove reports.',1],["ReportService#delete","ReportService#delete must call audit.record(user, report) after reports.delete(report). Reason: Auditors see who removed a report.",0],["ReportService#delete","Normal staff cannot remove reports.",1],["ReportService#delete","ReportService#delete must call reports.delete(report) only for administrators.",1]]},
{id:"null",head:'no longer checks "customer.getEmail() == null"',files:{...bean("Customer",["String","email"]),...java("ReceiptService",`    private final Mailer mailer;
    private final Templates templates;

    public void sendReceipt(Customer customer, Order order) {
        if (customer.getEmail() == null) {
            return;
        }
        String text = templates.render(order);
        mailer.send(customer.getEmail(), text);
    }`)},edits:[["ReceiptService",`        if (customer.getEmail() == null) {
            return;
        }
`,""]],alt:[["ReceiptService",`        if (customer.getEmail() == null) {
            return;
        }
        String text = templates.render(order);
        mailer.send(customer.getEmail(), text);`,`        if (customer.getEmail() != null) {
            String text = templates.render(order);
            mailer.send(customer.getEmail(), text);
        }`]],rules:[["ReceiptService#sendReceipt","ReceiptService#sendReceipt must return without calling mailer.send if customer.getEmail() is null. Reason: Customers without an address must not stop the checkout.",1],["ReceiptService#sendReceipt","ReceiptService#sendReceipt must call templates.render(order) before mailer.send. Reason: The mail contains the finished receipt.",0]]},
{id:"text-arg",head:'calls publisher.publish("order-updated", order) instead of publisher.publish("order-created", order)',files:{...java("OrderService",`    private final Orders orders;
    private final Publisher publisher;

    public void place(Order order) {
        orders.save(order);
        publisher.publish("order-created", order);
    }`)},edits:[["OrderService",'"order-created"','"order-updated"']],rules:[["OrderService#place",'OrderService#place must call publisher.publish with "order-created", so that the warehouse starts packing.',1],["OrderService#place","OrderService#place must call orders.save(order) before publisher.publish. Reason: The warehouse finds the order when the message arrives.",0],["OrderService#place","OrderService#place must publish an event for every new order.",null]]},
{id:"bool-arg",head:'calls account.setLocked(false) instead of account.setLocked(true)',files:{...bean("Account",["boolean","locked"],["int","attempts"]),...java("LoginGuard",`    private final Accounts accounts;

    public void lock(Account account) {
        account.setLocked(true);
        account.setAttempts(0);
        accounts.save(account);
    }`),...java("LoginService",`    private final Sessions sessions;

    public void login(Account account) {
        if (account.isLocked()) {
            return;
        }
        sessions.open(account);
    }`)},edits:[["LoginGuard","setLocked(true)","setLocked(false)"]],rules:[["LoginGuard#lock","LoginGuard#lock must call account.setLocked(true) before accounts.save(account), so that nobody can go on guessing.",1],["LoginGuard#lock","LoginGuard#lock must call account.setAttempts(0). Reason: Counting starts again after the lock is lifted.",0],["LoginService#login","LoginService#login must return without calling sessions.open if account.isLocked(). Reason: A locked account stays closed.",1],["LoginGuard#lock","LoginGuard#lock must lock the account and save it.",1]]},
{id:"order",head:'calls payments.charge before orders.save',files:{...java("Checkout",`    private final Orders orders;
    private final Payments payments;

    public void pay(Order order) {
        if (!order.isConfirmed()) {
            return;
        }
        orders.save(order);
        payments.charge(order);
    }`)},edits:[["Checkout",`        orders.save(order);
        payments.charge(order);`,`        payments.charge(order);
        orders.save(order);`]],alt:[["Checkout",`        if (!order.isConfirmed()) {
            return;
        }
        orders.save(order);
        payments.charge(order);`,`        if (order.isConfirmed()) {
            orders.save(order);
            payments.charge(order);
        }`]],rules:[["Checkout#pay","Checkout#pay must call orders.save(order) before payments.charge(order), so that every charge has an order.",1],["Checkout#pay","Checkout#pay must call payments.charge(order) only if order.isConfirmed(). Reason: Customers pay only for what they confirmed.",0],["Checkout#pay","No customer is charged without a stored order.",1]]},
{id:"exception",head:'no longer throws CouponExpiredException',files:{...java("CouponService",`    private final Carts carts;

    public void redeem(Coupon coupon, Cart cart) {
        if (coupon.isExpired()) {
            throw new CouponExpiredException(coupon);
        }
        cart.apply(coupon);
        carts.save(cart);
    }`)},edits:[["CouponService","throw new CouponExpiredException(coupon);","return;"]],rules:[["CouponService#redeem","CouponService#redeem must throw CouponExpiredException if coupon.isExpired(). Reason: Customers see why the price did not drop.",1],["CouponService#redeem","CouponService#redeem must call cart.apply(coupon) before carts.save(cart). Reason: The saved cart has the lower price.",0],["CouponService#redeem","CouponService#redeem must not end silently for an expired coupon.",1]]},
{id:"return",head:'returns "REJECTED" instead of "MANUAL_REVIEW"',files:{...java("ClaimService",`    public String decide(Claim claim) {
        if (claim.isSuspicious()) {
            return "MANUAL_REVIEW";
        }
        return claim.isCovered() ? "APPROVED" : "REJECTED";
    }`)},edits:[["ClaimService",'"MANUAL_REVIEW"','"REJECTED"']],rules:[["ClaimService#decide",'ClaimService#decide must return "MANUAL_REVIEW" if claim.isSuspicious(), so that a person looks at it.',1],["ClaimService#decide",'ClaimService#decide must return "APPROVED" only if claim.isCovered(). Reason: Nobody is paid without cover.',0],["ClaimService#decide","ClaimService#decide must return \"REJECTED\" only if claim.isCovered() is false.",1]]},
{id:"words",head:'no longer checks "member.isSuspended()"',files:{...bean("Member",["boolean","suspended"]),...java("GymDoor",`    private final Door door;
    private final VisitLog visits;

    public void enter(Member member) {
        if (member.isSuspended()) {
            return;
        }
        door.open();
        visits.add(member);
    }`)},edits:[["GymDoor",`        if (member.isSuspended()) {
            return;
        }
`,""]],alt:[["GymDoor",`        if (member.isSuspended()) {
            return;
        }
        door.open();
        visits.add(member);`,`        if (!member.isSuspended()) {
            door.open();
            visits.add(member);
        }`]],rules:[["GymDoor#enter","Suspended members do not get into the building.",1],["GymDoor#enter","Every visit is written down for the insurance.",null]]},
{id:"trace",head:'no longer calls auditLog.write',files:{...java("PatientRecords",`    private final Records records;
    private final AuditLog auditLog;

    public void read(Doctor doctor, Patient patient) {
        if (!doctor.treats(patient)) {
            throw new ForbiddenException();
        }
        auditLog.write(doctor, patient);
        records.show(patient);
    }`)},edits:[["PatientRecords","        auditLog.write(doctor, patient);\n",""]],rules:[["PatientRecords#read","Every look into a patient record leaves an entry in the audit log.",1],["PatientRecords#read","Only the treating doctor may open a patient record.",0],["PatientRecords#read","PatientRecords#read must throw ForbiddenException if doctor.treats(patient) is false. Reason: Patients decide who sees their data.",0]]},
{id:"and-or",files:{...java("LoanEligibility",`    public boolean qualifies(Applicant applicant) {
        return applicant.isEmployed() && !applicant.hasDefaulted();
    }`)},edits:[["LoanEligibility","&&","||"]],rules:[["LoanEligibility#qualifies","LoanEligibility#qualifies must return true only if applicant.isEmployed() and not applicant.hasDefaulted(). Reason: Loans go to people who can pay them back.",1]]},
{id:"writer-reader",head:'no longer calls document.setArchived(true)',files:{...bean("Document",["boolean","archived"]),...java("ArchiveService",`    private final Documents documents;
    private final Storage storage;

    public void archive(Document document) {
        document.setArchived(true);
        documents.save(document);
        storage.compress(document);
    }`),...java("SearchIndex",`    private final Index index;

    public void add(Document document) {
        if (document.isArchived()) {
            return;
        }
        index.put(document);
    }`)},edits:[["ArchiveService","        document.setArchived(true);\n",""]],rules:[["ArchiveService#archive","ArchiveService#archive must call storage.compress(document) after documents.save(document). Reason: A failed compression loses nothing.",0],["SearchIndex#add","SearchIndex#add must return without calling index.put if document.isArchived() is true. Reason: Old documents do not show up in search.",1]]},
{id:"country",head:'checks "invoice.getCountry().equals("FR")" instead of "invoice.getCountry().equals("DE")"',files:{...java("TaxService",`    private final Invoices invoices;

    public void bill(Invoice invoice) {
        if (invoice.getCountry().equals("DE")) {
            invoice.addTax();
        }
        invoices.save(invoice);
    }`)},edits:[["TaxService",'"DE"','"FR"']],rules:[["TaxService#bill",'TaxService#bill must call invoice.addTax() only if invoice.getCountry() is "DE", so that tax is charged at home only.',1],["TaxService#bill","TaxService#bill must call invoices.save(invoice) for every invoice. Reason: Accounting needs all of them.",0]]},
{id:"loop",head:'no longer checks "reader.hasUnsubscribed()"',files:{...java("Newsletter",`    private final Mailer mailer;

    public void send(List<Reader> readers, Issue issue) {
        for (Reader reader : readers) {
            if (reader.hasUnsubscribed()) {
                continue;
            }
            mailer.send(reader, issue);
        }
        issue.markSent();
    }`,"import java.util.List;\n\n")},edits:[["Newsletter",`            if (reader.hasUnsubscribed()) {
                continue;
            }
`,""]],rules:[["Newsletter#send","Newsletter#send must continue with the next reader if reader.hasUnsubscribed() is true. Reason: Writing to people who left is not allowed.",1],["Newsletter#send","Newsletter#send must call issue.markSent() after the loop. Reason: An issue goes out only once.",0],["Newsletter#send","Newsletter#send must call mailer.send only for readers who still want mail.",1]]},

{id:"enum-arg",head:'calls ticket.setPriority(Priority.LOW) instead of ticket.setPriority(Priority.HIGH)',files:{...enm("Priority","LOW, HIGH"),...java("TicketDesk",`    private final Tickets tickets;

    public void escalate(Ticket ticket) {
        ticket.setPriority(Priority.HIGH);
        tickets.save(ticket);
    }`)},edits:[["TicketDesk","Priority.HIGH","Priority.LOW"]],rules:[["TicketDesk#escalate","TicketDesk#escalate must call ticket.setPriority(Priority.HIGH), so that somebody answers today.",1],["TicketDesk#escalate","TicketDesk#escalate must call tickets.save(ticket) after ticket.setPriority. Reason: The board shows the new priority.",0]]},
{id:"catch",head:'no longer calls alerts.raise',files:{...java("ImportJob",`    private final Rows rows;
    private final Alerts alerts;

    public void run(Batch batch) {
        try {
            rows.insert(batch);
        } catch (InsertFailedException e) {
            alerts.raise(batch);
            throw e;
        }
        batch.close();
    }`)},edits:[["ImportJob","            alerts.raise(batch);\n            throw e;\n",""]],rules:[["ImportJob#run","ImportJob#run must call alerts.raise(batch) if rows.insert fails. Reason: Someone repairs the import the same night.",1],["ImportJob#run","ImportJob#run must call batch.close() after rows.insert(batch). Reason: Open batches block the next night.",null]]},
{id:"field",head:'sets open = true instead of false',files:{...java("Valve",`    private boolean open;
    private final Pump pump;

    public void shut() {
        pump.stop();
        this.open = false;
    }`)},edits:[["Valve","this.open = false","this.open = true"]],rules:[["Valve#shut","Valve#shut must set open to false. Reason: The display shows the real state.",1],["Valve#shut","Valve#shut must call pump.stop() for every valve. Reason: No pressure on a closed valve.",0]]},
{id:"const",head:'uses FORMAT = "ISO-8859-1" instead of "UTF-8"',files:{...java("Export",`    private static final String FORMAT = "UTF-8";
    private final Writer writer;

    public void export(Table table) {
        if (table.isEmpty()) {
            return;
        }
        writer.write(table, FORMAT);
    }`)},edits:[["Export",'"UTF-8"','"ISO-8859-1"']],rules:[["Export#export","Export#export must call writer.write(table, FORMAT) with UTF-8. Reason: Names with accents stay readable.",1],["Export#export","Export#export must return if table.isEmpty(). Reason: Partners reject empty files.",0]]},
{id:"query",files:{...java("MemberList",`    private final Members members;
    private final Printer printer;

    public void print() {
        List<Member> found = members.findActive();
        printer.print(found);
    }`,"import java.util.List;\n\n")},edits:[["MemberList","findActive()","findAll()"]],rules:[["MemberList#print","MemberList#print must call members.findActive(), so that former members are not listed.",1],["MemberList#print","MemberList#print must call printer.print once. Reason: Paper is expensive.",0]]},
{id:"transaction",head:'no longer has @Transactional',files:{...java("Transfer",`    private final Accounts accounts;

    @Transactional
    public void move(Account from, Account to, Money money) {
        accounts.debit(from, money);
        accounts.credit(to, money);
    }`)},edits:[["Transfer","    @Transactional\n",""]],rules:[["Transfer#move","Transfer#move must run in one transaction. Reason: Money never disappears halfway.",1],["Transfer#move","Transfer#move must call accounts.debit before accounts.credit. Reason: Nobody gets money the other one does not have.",null]]},
{id:"two-roles",head:'checks "user.isGuest()" instead of "user.isGuest() || page.isLocked()"',files:{...java("Wiki",`    private final Pages pages;

    public void edit(User user, Page page) {
        if (user.isGuest() || page.isLocked()) {
            throw new NotAllowedException();
        }
        pages.store(page);
        page.touch();
    }`)},edits:[["Wiki","user.isGuest() || page.isLocked()","user.isGuest()"]],alt:[["Wiki",`        if (user.isGuest() || page.isLocked()) {
            throw new NotAllowedException();
        }`,`        if (user.isGuest()) {
            throw new NotAllowedException();
        }
        if (page.isLocked()) {
            throw new NotAllowedException();
        }`]],rules:[["Wiki#edit","Wiki#edit must throw NotAllowedException if page.isLocked(). Reason: Reviewed pages stay as they are.",1],["Wiki#edit","Wiki#edit must throw NotAllowedException if user.isGuest(). Reason: Every edit has an author.",null],["Wiki#edit","Wiki#edit must call page.touch() after pages.store(page). Reason: The date belongs to the stored text.",0]]},
{id:"same-call",files:{...enm("Action","CLEANED, FILLED, REPAIRED, REPORT, DIRTY"),...bean("Report",["String","condition"],["int","food"]),...java("Awards",`    public List<Action> awardsFor(Report report, Report earlier) {
        List<Action> awards = new ArrayList<>();
        if (earlier == null) {
            awards.add(Action.REPORT);
            return awards;
        }
        if (report.getFood() > 0) {
            awards.add(Action.FILLED);
        }
        if (earlier.getCondition().equals("dirty") && report.getCondition().equals("good")) {
            awards.add(Action.CLEANED);
        }
        if (earlier.getCondition().equals("out of order") && report.getCondition().equals("good")) {
            awards.add(Action.REPAIRED);
        }
        awards.add(Action.REPORT);
        return awards;
    }`,"import java.util.ArrayList;\nimport java.util.List;\n\n")},edits:[["Awards","report.getFood() > 0","report.getFood() > earlier.getFood()"],["Awards",`        awards.add(Action.REPORT);
        return awards;
    }
}`,`        if (!earlier.getCondition().equals("dirty") && report.getCondition().equals("dirty")) {
            awards.add(Action.DIRTY);
        }
        awards.add(Action.REPORT);
        return awards;
    }
}`]],rules:[["Awards#awardsFor","Awards#awardsFor must call awards.add(Action.FILLED) only if report.getFood() > 0. Reason: Full fridges help people.",1],
 ["Awards#awardsFor","Awards#awardsFor must always add Action.REPORT at the end. Reason: Every report gets a base reward, ensuring acknowledgment.",0],
 ["Awards#awardsFor","Awards#awardsFor must reward Action.REPAIRED only if earlier.getCondition().equals('out of order') and report.getCondition().equals('good'). Reason: Maintenance efforts are acknowledged and incentivized.",0]]},
];
