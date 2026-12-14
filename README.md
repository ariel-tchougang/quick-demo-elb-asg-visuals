# The Coffee Shop at rush hour — Elastic Load Balancing and Auto Scaling, animated

*Version française : [README-fr.md](./README-fr.md)*

**Online:** <https://ariel-tchougang.github.io/quick-demo-elb-asg-visuals/> (GitHub Pages, the same page; it still works offline from a copy).

An animated web page that explains **load balancing (Elastic Load Balancing)** and **Amazon EC2
Auto Scaling** with a coffee shop at rush hour. A floor manager hands each order to a barista,
while the team grows and shrinks with the crowd.

It is made for an audience meeting these services for the first time, in an introductory course
or a meetup. You drive everything with buttons and sliders, so you can stage a rush hour, change
the routing algorithm or make a barista fall ill at the exact moment you are talking about it.

> [!WARNING]
> **This is an animation, not a client for AWS.** The page calls no AWS service, needs no
> account and creates nothing. The behaviours you see on screen follow the documented behaviour
> of Elastic Load Balancing and Amazon EC2 Auto Scaling, with the simplifications listed in
> [How faithful is it?](#how-faithful-is-it).

| Day mode | Night mode |
|---|---|
| ![ELB scene](docs/elb-scene.png) | ![ELB scene, night mode](docs/elb-scene-dark.png) |

It is the second half of a pair. The companion demo
[Amazon SQS and Amazon SNS](https://ariel-tchougang.github.io/quick-demo-sqs-sns-visuals/) ([repository](https://github.com/ariel-tchougang/quick-demo-sqs-sns-visuals)) shows
the same coffee shop with an order line. Show it first: the lesson here, *a load balancer
doesn't queue*, leans on it.

---

## Run it

Open [`index.html`](./index.html) in a recent browser (Edge, Chrome, Firefox or Safari). That's
all. There's no install, no build and no server, and it works offline: double-click the file, or
publish the folder with GitHub Pages or any static host.

Useful addresses (append to the page URL):

| Address | Opens |
|---|---|
| `?lang=fr` / `?lang=en` | the page in French or English (the button in the top right toggles it too) |
| `?theme=dark` / `?theme=light` | night or day mode, without remembering it (for screenshots) |
| `?auto=1` | the scene on its own: calm, rush hour in round robin then in least outstanding requests, back to calm, a sick barista, in a loop |

The page starts in the system's light or dark theme. The 🌙/☀️ button in the top right switches
between day mode (bright rooms, weak projectors) and night mode, and remembers the choice. The
page also follows the *reduce motion* setting: with reduced motion, things change place without
travelling across the screen.

---

## The scene: rush hour

The same coffee shop, but the order line is gone. A floor manager stands in the middle and hands
each order straight to a barista. The team adjusts itself to the crowd.

| On screen | In AWS |
|---|---|
| Registers and the mobile app (open them with − / +; rush hour opens them all and speeds them up) | incoming **traffic** |
| The floor manager | **Elastic Load Balancing** (an Application Load Balancer) |
| *Round robin* / *Least outstanding requests* | the target group's routing algorithm (`round_robin`, the default, or `least_outstanding_requests`) |
| A barista with 2, 3 or 4 stations, drawn at random: that many drinks at once, plus one waiting place | an instance of a given size in a **mixed fleet** of instance types |
| The orders on a barista's counter | the requests in flight on a **target** |
| The team, with min / desired / max | an **Auto Scaling group** |
| "Aim for 15 orders per barista per minute", counting every order, turned-away ones included | a **target tracking** policy on requests per target (`ALBRequestCountPerTarget`) |
| 🚶 A barista arriving and putting an apron on | instance launch and **warm-up**: no orders yet |
| 👋 A barista leaving after finishing the counter | scale-in with **deregistration delay** (draining) |
| 🤒 A sick barista, set aside after failed checks, then replaced | **health checks** and replacement |
| 😞 No room at the register, ⌛ a timeout on the app: a customer turned away, shown as a rate over the last 30 s | an error returned to the client when capacity is short |
| The orders on a sick barista's counter go to *Orders to review*, and the customers wait a little longer | requests in flight on a failing instance: they fail, unless the work was kept somewhere it can be replayed from, such as a queue |
| *Orders to review* | an **SQS queue** the application writes failed orders to |

**The lesson: a load balancer doesn't queue.** In the [SQS demo](https://ariel-tchougang.github.io/quick-demo-sqs-sns-visuals/), a rush only makes the
line longer and nothing is lost. Here, each order goes straight to a counter, and when every counter
is full, the customer is turned away. During a rush the policy calls in more baristas at once,
but each one needs a warm-up, so a few customers are turned away before capacity catches up. The chart
shows it live: the capacity area follows the load with a delay, while red bars mark the customers
turned away. Then it comes down more slowly, one barista at a time.

### A 5-minute walkthrough

1. **Calm.** One register, two baristas. The floor manager hands orders out in turn.
2. **Rush hour.** Register 2 and the mobile app open. The demand jumps, and since the policy
   counts every order, desired capacity jumps with it in one go. New baristas arrive… and while
   they put their aprons on, customers are turned away: the rate climbs to about a quarter.
   *"That's why we set a minimum, and why warm-up time matters."* Replay it with Min at 4: far
   fewer customers turned away.
3. **Caught up.** The rate over the last 30 seconds drops back to 0 %: capacity has caught up
   with the demand.
4. **Back to calm.** The team shrinks one barista at a time, and each one finishes the counter
   before leaving. *"You pay for what you use."*
5. **A barista falls ill.** Orders keep arriving at that barista until two health checks fail.
   Then the floor manager stops sending, and the group launches a replacement with a new number.
   Nobody tells a seated customer that the order is lost: the orders that were on the counter go
   to *Orders to review* (🤒), and the manager re-sends them with ♻️. *"The queue is what lets us
   replay the work instead of losing it."*
6. **Auto Scaling off**, then rush hour: the team stays as set, and the customers turned away
   pile up. That's the manual scaling of the SQS demo, minus the queue to absorb the peak.

### What does "balanced" mean? (3 more minutes)

The baristas don't all have the same size: 2, 3 or 4 stations, drawn at random as each one
arrives. Start a rush hour in **round robin**, the default of an Application Load Balancer, and
wait for the team to be complete. Customers are still turned away, and the panel says how many
*while another barista had room*. The chart agrees: the real capacity is above the demand, yet
red bars keep coming. Round robin sends **the same number** of orders to everyone, so the
2-station baristas overflow while the 4-station ones have free stations.

Switch to **least outstanding requests**: each order goes to the barista with the fewest orders
in progress, and the turned-away count stops growing. *"Balanced doesn't mean the same number of
requests for everyone. It means a load that fits each one."*

To go further: the scaling policy has the same blind spot. Its target ("15 orders per barista per
minute") is the right throughput for an average barista, not for a small or a big one. For a
mixed fleet, an Auto Scaling group can count capacity in units with **instance weights**: a big
instance counts for several units of the desired capacity.

## How faithful is it?

The page simplifies on purpose. Here's what to keep in mind before transposing it to a real
system:

| In the animation | In reality |
|---|---|
| Full counters: the customer is turned away at once. | A load balancer still forwards the request. A saturated target slows down, and the client gets an error or a timeout. A 503 straight from the load balancer usually means "no healthy target". |
| With least outstanding requests, the floor manager skips full counters, then picks the barista with the fewest orders in progress. | A load balancer doesn't know a target's capacity: it counts the requests in progress. A saturated target, slower to answer, piles them up and so receives fewer new ones. A full counter stands for that here. |
| Round robin sends to a full counter, and the customer is turned away at once. | Round robin doesn't look at how busy a target is either; the overloaded target slows down and its clients get errors or timeouts. |
| A sick barista's orders wait on the board. | When an instance fails, its in-flight requests fail. They're saved only if the client retries (ideally on an idempotent operation) or if the work was already in a queue. |
| *Orders to review* behaves like a dead-letter queue. | A load balancer has no DLQ. Here the application writes failed orders to an SQS queue, and there's no `maxReceiveCount`, since nobody consumes a queue upstream. It's a legitimate pattern, but not a redrive policy. |
| Scaling reacts within seconds; a warm-up lasts 6 seconds. | Policies work on CloudWatch metrics aggregated over a minute or more (such as requests per target or average CPU), and an EC2 instance takes a minute or more to be ready. |

> [!WARNING]
> The numbers on screen (time to make a drink, order rate, warm-up, stations per barista) are
> chosen for readability, not taken from AWS quotas. For the real limits, see the
> [Application Load Balancer quotas](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-limits.html)
> and [Amazon EC2 Auto Scaling quotas](https://docs.aws.amazon.com/autoscaling/ec2/userguide/ec2-auto-scaling-quotas.html) pages.

---

## Under the hood

```text
quick-demo-elb-asg-visuals/
├── index.html          the page (no build, classic scripts, works from file://)
├── css/style.css       light and dark themes
├── js/
│   ├── i18n.js         English and French texts
│   ├── autoscaler.js   the target-tracking policy (no DOM)
│   ├── sim-elb.js      the load balancer + Auto Scaling simulation (no DOM)
│   ├── ui-common.js    DOM helpers and animations
│   ├── ui-elb.js       the scene
│   └── app.js          routing, language, page chrome
├── tests/              tests of the simulation and of the scaling policy
└── docs/               screenshots for this README (day and night)
```

The simulation is plain JavaScript with no dependency on the page, so its behaviour is tested
on its own. With Node.js 18 or later:

```bash
node --test
```

---

## License

MIT, see [LICENSE](./LICENSE).
