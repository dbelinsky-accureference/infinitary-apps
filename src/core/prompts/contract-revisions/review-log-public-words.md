# The Review log publishes only words written for it

Outside request: item 5, "Review log", of https://github.com/dbelinsky-accureference/forge/issues/3.
It asks for one Review log on a reviewed change's pull request, with each round's findings and the builder's response.

Where the project lives is public by the public-writing rules, and the author judges what goes there while the host redacts nothing.
So the log publishes typed counts and only words their author wrote for it: a finding's text and the builder's report stay private.

- **The reviewer's account of a round** (home: the review instruction part of the reviewer's brief, beside the typed review's fields).
  It adds: "published: the round's findings in a few plain sentences, which the pull request's Review log publishes beside their counts; public-writing rules apply (write for a stranger)."
  The typed review record gains the optional `published` field, and the careful-change skill's `validation-shape.json` carries it.
- **The builder's public answer** (home: the report tool's `review_answer` parameter).
  Its description: "Your answer to a review's findings as the pull request's Review log publishes it; public-writing rules apply (write for a stranger). The report itself stays private."
- **When the builder gives it** (home: `REVIEW_HANDOFF_NEXT.fix`).
  After the sentence asking for the answer to the findings, it adds: "Give that answer for the pull request's Review log in review_answer too."

The Firstmate's prompt and tools are unchanged.
A crewmate's fixed context grows by the `review_answer` parameter, about 45 tokens; the brief and the wake grow by about 60 tokens where they are served.

No served sentence is removed or altered: each line above is added beside the sentences already there.
