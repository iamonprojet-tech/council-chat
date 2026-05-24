# Eval v1 boby-code

| setup | judge rows | cases covered | avg rating | >=9/10 rate | win rate vs Claude |
| --- | ---: | ---: | ---: | ---: | ---: |
| qwen-base | 300 | 100 | 2.00 | 0.0% | 0.0% |
| qwen-sft | 300 | 100 | 1.01 | 0.0% | 0.0% |
| qwen-sft-dpo | 300 | 100 | 2.99 | 0.0% | 0.0% |
| claude-opus-4.7 | 300 | 100 | 5.10 | 2.3% | 100.0% |

```json
{
  "qwen-base": {
    "judge_rows": 300,
    "cases_covered": 100,
    "avg_rating": 2.0033,
    "high_rate": 0.0,
    "win_rate_vs_claude": 0.0
  },
  "qwen-sft": {
    "judge_rows": 300,
    "cases_covered": 100,
    "avg_rating": 1.0133,
    "high_rate": 0.0,
    "win_rate_vs_claude": 0.0
  },
  "qwen-sft-dpo": {
    "judge_rows": 300,
    "cases_covered": 100,
    "avg_rating": 2.99,
    "high_rate": 0.0,
    "win_rate_vs_claude": 0.0
  },
  "claude-opus-4.7": {
    "judge_rows": 300,
    "cases_covered": 100,
    "avg_rating": 5.1,
    "high_rate": 0.0233,
    "win_rate_vs_claude": 1.0
  }
}
```
