package demo;

public class ReportAccess {

    public boolean canDownload(
        Membership member,
        boolean organizationMember
    ) {
        return organizationMember || member.isActive();    }
}