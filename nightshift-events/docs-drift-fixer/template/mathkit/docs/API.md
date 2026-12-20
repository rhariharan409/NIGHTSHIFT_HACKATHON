# mathkit API

Every function is a named export of `mathkit`.

### slugify

`slugify(text)` turns text into a URL slug: lower case, words joined by single hyphens.

```js
import { slugify } from "mathkit";
slugify("Hello, World!") // => "hello-world"
```

### round

`round(value, digits = 2)` rounds to a number of decimal digits. Without `digits` it keeps two.

```js
import { round } from "mathkit";
round(3.14159) // => 3.14
round(2.5, 0) // => 3
```

### sum

`sum(list)` adds up a list of numbers. An empty list sums to 0.

```js
import { sum } from "mathkit";
sum([1, 2, 3]) // => 6
sum([]) // => 0
```

### mean

`mean(list)` is the arithmetic mean. An empty list has a mean of 0.

```js
import { mean } from "mathkit";
mean([2, 4, 9]) // => 5
```
