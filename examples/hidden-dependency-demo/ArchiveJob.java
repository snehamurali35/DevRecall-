package demo;

public class ArchiveJob {
    private final OrderStore store;
    private final Archive archive;

    public ArchiveJob(OrderStore store, Archive archive) {
        this.store = store;
        this.archive = archive;
    }

    public void archiveFinishedOrders() {
        for (Order order : store.all()) {
            if (order.getPhase() == OrderPhase.CLOSED) {
                archive.add(order);
            }
        }
    }

    interface Archive { void add(Order order); }
}
