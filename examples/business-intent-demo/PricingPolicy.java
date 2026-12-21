package demo;

// Business calculations are independent of persistence and authorization.
public class PricingPolicy {
    public double total(double base, double discount, double taxMultiplier) {
        double subtotal = base - discount;
        return subtotal * taxMultiplier;
    }
}
