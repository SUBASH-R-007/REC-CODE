#!/usr/bin/env bash
# Give javac a class archive of its own: lib/recx-javac.jsa in the pinned JDK.
#
# Compiling is most of what judging Java costs, and most of a compile is the
# compiler starting: the JVM loads and verifies about two thousand of javac's
# own classes before it reads the student's file. This records them, loaded,
# in an archive the JVM maps instead. With the catalog's lighter JIT
# (-XX:TieredStopAtLevel=1) a small program compiles in under half the time
# (docs/JUDGE.md §6).
#
# It is to javac what build-gcc-pch.sh is to g++: an extra file that only
# ever makes a compile faster. The class files are byte for byte the same
# with and without it (verify-toolchains.sh compares them), and a JVM that
# cannot map it (-Xshare:auto, the catalog's setting) compiles without it.
# So it is added to the JDK's directory, not a new toolchain. How a student's
# program RUNS is untouched: that is lib/recx-appcds.jsa, install-temurin.sh.
#
# Idempotent; run as root after install-temurin.sh. The archive must be dumped
# by this JDK, with these options, on the base archive the JDK ships.
set -euo pipefail

JDK="/opt/toolchains/temurin-21.0.4+7"
JSA="lib/recx-javac.jsa"
# Must equal the -J options of java21's compile argv in
# packages/shared/src/languages.ts, less those that name the archive.
JVM_FLAGS=(-XX:+UseSerialGC -XX:ActiveProcessorCount=1 -XX:TieredStopAtLevel=1)

if [[ $EUID -ne 0 ]]; then
  echo "install-javac-cds.sh must run as root" >&2
  exit 1
fi
if [[ ! -x "$JDK/bin/javac" ]]; then
  echo "the pinned JDK is not at ${JDK}: run install-temurin.sh first" >&2
  exit 1
fi

# Classes javac took from the archive: "(top)" is this one, not the JDK's own.
mapped() {
  "$JDK/bin/javac" "${JVM_FLAGS[@]/#/-J}" -J-XX:SharedArchiveFile="$1" -J-Xshare:auto \
    -J-Xlog:class+load -version 2>/dev/null | grep -c 'shared objects file (top)' || true
}
if [[ -f "$JDK/$JSA" && "$(mapped "$JDK/$JSA")" -gt 0 ]]; then
  echo "javac archive already installed at ${JDK}/${JSA}"
  exit 0
fi

work="$(mktemp -d /var/tmp/javac-cds.XXXXXX)"
trap 'rm -rf "$work"' EXIT
mkdir "$work/out"
# What students write: nested generics, lambdas, streams, records, switch
# expressions, string formatting, an inner class and an anonymous one.
cat > "$work/Main.java" <<'JAVA'
import java.io.*;
import java.math.*;
import java.util.*;
import java.util.function.*;
import java.util.stream.*;

public class Main {
    record Edge(int to, long weight) implements Comparable<Edge> {
        public int compareTo(Edge o) { return Long.compare(weight, o.weight); }
    }
    enum Kind { SMALL, LARGE }
    sealed interface Shape permits Square, Circle {}
    record Square(int side) implements Shape {}
    record Circle(int radius) implements Shape {}

    static class Node<T extends Comparable<T>> {
        T key; Node<T> left, right;
        Node(T key) { this.key = key; }
        void add(T k) {
            if (k.compareTo(key) < 0) { if (left == null) left = new Node<>(k); else left.add(k); }
            else { if (right == null) right = new Node<>(k); else right.add(k); }
        }
    }

    static int area(Shape s) {
        return switch (s) { case Square q -> q.side() * q.side(); case Circle c -> 3 * c.radius() * c.radius(); };
    }

    static long[] shortest(List<List<Edge>> graph, int source) {
        long[] dist = new long[graph.size()];
        Arrays.fill(dist, Long.MAX_VALUE);
        PriorityQueue<Edge> queue = new PriorityQueue<>();
        queue.add(new Edge(source, dist[source] = 0));
        while (!queue.isEmpty()) {
            Edge e = queue.poll();
            if (e.weight() > dist[e.to()]) continue;
            for (Edge n : graph.get(e.to()))
                if (e.weight() + n.weight() < dist[n.to()]) queue.add(new Edge(n.to(), dist[n.to()] = e.weight() + n.weight()));
        }
        return dist;
    }

    public static void main(String[] args) throws IOException {
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in));
        StringTokenizer st = new StringTokenizer(in.readLine());
        int n = Integer.parseInt(st.nextToken());
        Map<Integer, List<Integer>> groups = new TreeMap<>(Comparator.reverseOrder());
        for (int i = 0; i < n; i++) groups.computeIfAbsent(i % 3, k -> new ArrayList<>()).add(i);
        Function<Integer, Integer> square = x -> x * x;
        BiFunction<Integer, Integer, Integer> plus = Math::addExact;
        String joined = groups.entrySet().stream().map(e -> e.getKey() + "=" + e.getValue())
            .collect(Collectors.joining(", ", "[", "]"));
        int total = IntStream.rangeClosed(1, n).filter(x -> x % 2 == 0).map(square::apply).sum();
        var kind = total > 10 ? Kind.LARGE : Kind.SMALL;
        String word = switch (kind) { case SMALL -> "small"; case LARGE -> { int t = total; yield "large" + t; } };
        List<List<Edge>> graph = new ArrayList<>();
        for (int i = 0; i <= n; i++) graph.add(new ArrayList<>());
        graph.get(0).add(new Edge(n, 2L));
        Node<String> root = new Node<>("m");
        for (char c : joined.toCharArray()) root.add(String.valueOf(c));
        Runnable print = new Runnable() { @Override public void run() { System.out.printf("%s %.2f%n", word, total / 2.0); } };
        print.run();
        long[][] grid = new long[3][4];
        outer:
        for (int i = 0; i < 3; i++) for (int j = 0; j < 4; j++) { if (i * j > 4) break outer; grid[i][j] ^= (long) i << j; }
        try (Scanner sc = new Scanner("1 2")) { while (sc.hasNextInt()) grid[0][0] += sc.nextInt() > 1 ? 1 : 0; }
        catch (IllegalStateException | NoSuchElementException e) { throw new RuntimeException(e); }
        finally { System.out.flush(); }
        System.out.println(new StringBuilder(joined).reverse() + " " + plus.andThen(square).apply(1, 2) + BigInteger.TWO.pow(70)
            + Arrays.toString(shortest(graph, 0)) + area(new Circle(2)) + Arrays.deepToString(grid));
    }
}
JAVA
"$JDK/bin/javac" "${JVM_FLAGS[@]/#/-J}" -J-XX:ArchiveClassesAtExit="$work/javac.jsa" -J-Xlog:disable \
  -encoding UTF-8 -d "$work/out" "$work/Main.java"
[[ -s "$work/javac.jsa" ]] || { echo "javac wrote no archive" >&2; exit 1; }

# Renamed into place whole: a compile that starts meanwhile sees all or none.
chmod u+w "$JDK/lib"
install -o root -g root -m 0444 "$work/javac.jsa" "$JDK/lib/.recx-javac.jsa.new"
mv -T "$JDK/lib/.recx-javac.jsa.new" "$JDK/$JSA"
chmod a-w "$JDK/lib"

classes="$(mapped "$JDK/$JSA")"
[[ "$classes" -gt 0 ]] || { echo "javac does not map the archive it wrote" >&2; exit 1; }
echo "javac archive at ${JDK}/${JSA}: $(du -h "$JDK/$JSA" | cut -f1)"
