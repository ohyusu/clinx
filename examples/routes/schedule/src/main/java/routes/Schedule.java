package routes;

import java.util.List;

/** Page numbers are one-based. Every departure is in one of two districts. */
public final class Schedule {
    private Schedule() {}
    public record Stop(String district, String name) {}
    public static List<Stop> find(String district) {
        return List.of(new Stop("north", "Pines"), new Stop("west", "Ferry"),
                new Stop("north", "Cliffs")).stream()
                .filter(stop -> district == null || district.equals(stop.district())).toList();
    }
}
