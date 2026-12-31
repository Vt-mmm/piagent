# Publish cho team dùng
<!-- language: vi; english-index: docs-site/content/en/team.html -->

## Mục tiêu

Team khác có thể cài cùng một Pi platform mà không lấy secret của maintainer.

## Cách phát hành

### Git repo

Dùng tag hoặc reviewed commit cho team/repo cần reproducible lock:

```bash
pi install git:github.com/Vt-mmm/piagent@vX.Y.Z
```

Pin tag hoặc commit cho `.pi/settings.json` đã commit vào project. Luồng cài host, terminal helper, Pi package, update và rollback canonical nằm tại [release/install policy](release-install-policy.md).

Moving latest chỉ dành cho máy cá nhân hoặc sandbox chấp nhận thay đổi không đồng bộ:

```bash
pi install git:github.com/Vt-mmm/piagent
```

### npm private package

Dùng khi muốn version/publish chuẩn:

```bash
pi install npm:@your-scope/platform@x.y.z
```

### Local path

Dùng khi dev platform trên một máy, không commit source này vào project team:

```bash
pi install /path/to/piagent
```

## Versioning

- `1.57.2`: Harness bắt buộc check và review thì chạy trước commit, push hoặc pull request, sửa xong mới commit một lần; commit không làm mất kết quả check và review; sửa góp ý không chặn không kéo thêm review; lệnh commit, push, merge của member giữ nguyên cho phần sửa sau review.
- `1.57.1`: chạy trên Pi 1.12.0 (cài đè sẽ cập nhật Pi cùng lúc); lệnh lỗi giống hệt nhau 3 lần thì nhắc agent đổi cách, từ lần thứ 6 thì từ chối cho tới khi có gì thay đổi (Always bypass chỉ nhắc); báo lỗi Go, Python, Java ngay sau khi sửa file; thay đổi rủi ro được đối chiếu với danh sách viết từ yêu cầu gốc, và agent được nhắc dùng thử khi sửa giao diện; Claude tóm tắt ở 400k token thay cho 300k. Advisory `minimatch` (treo CPU khi dựng mẫu tìm file) đi kèm Pi 1.12.0 được chấp nhận tới 2027-01-18.
- `1.57.0`: (tag, chưa publish do mỗi thư mục agent mới lại tải `fd` từ GitHub, kiểm tra release quá giờ) cùng nội dung 1.57.1.
- `1.56.0`: Always bypass mở hết: commit, push, merge chạy không hỏi, kiểm tra và review của Harness chỉ là gợi ý, chỉ còn hỏi trước khi xoá đường dẫn quan trọng (`/commit-ask on` để hỏi lại); bỏ `/autopilot`. Web UI gọn hơn, thêm theme Gọn, chữ trả lời hiện đều từng từ.
- `1.55.3`: session cá nhân và công ty biết Claude Opus 5.6 và Sonnet 5.6 (cửa sổ 1M, giá niêm yết); session công ty cần bản Agent Studio có phục vụ 5.6.
- `1.55.2`: session công ty chạy GPT-6.3 Astra qua Studio 0.60.0 (cửa sổ 272k, giá niêm yết, Fast mode); ws 8.23.4 và Vite 8.2.6 đóng advisory; tạm chấp nhận advisory của Pi host 1.3.0 tới 2027-01-18.
- `1.55.1`: cùng nội dung 1.55.0; chấp nhận tạm advisory picomatch (chỉ trong công cụ build web, chưa có bản vá) tới 2026-12-02.
- `1.55.0`: (tag, chưa publish do advisory picomatch mới) session công ty chạy GPT-6.2 Astra và Sol qua Studio 0.55.0 (cửa sổ 272k, giá niêm yết, Fast mode; Ultrafast không dùng).
- `1.54.4`: lệnh Docker chỉ bị coi là mất mạng khi đúng bước bị lỗi không tới được host (test trong container `--network=none` giữ nguyên output); tải hỏng trong bước build báo là mạng của container (DNS của Docker, VPN); lỗi mạng trích dòng nêu host.
- `1.54.3`: trong folder nhiều repo, chỉ bỏ thay đổi ở repo vừa thấy tiến trình khác sửa (việc làm qua nhiều repo được giữ), báo member file bị bỏ và nhận lại khi làm việc trong repo đó; danh sách repo đang làm lưu cùng cuộc trò chuyện; agent trả lời theo ngôn ngữ của member.
- `1.54.2`: trong folder nhiều repo, cuộc trò chuyện chỉ nhận thay đổi của repo mình làm việc; review bị tiến trình khác làm cũ dừng sau hai lần và nêu tên file; lượt xong mà chưa có check pass ghi rõ; Terminal gộp review chạy lại thành một dòng.
- `1.54.1`: tóm tắt theo context thật của từng model (GPT qua Codex ở 212k, Claude 1M ở 300k), subagent cũng được tóm tắt; review đọc ảnh, file sinh tự động và file dữ liệu lớn thành một dòng, mở tối đa 6 ảnh; receipt tách token mới, đọc lại cache và output.
- `1.54.0`: phase tách bước gốc và bước phát sinh, tối đa hai vòng phát sinh; explore, scout, advisor và `ask_user` đưa khuyến nghị là option 1 kèm evidence; thẻ conflict hiện từng bên; Always bypass chạy liên tục (`/autopilot`, hoặc trích lời member) không hỏi commit, push suốt cuộc trò chuyện; panel subagent hiện role và việc đang làm.
- `1.53.3`: `/compact` giữa các lượt tự mở lượt chạy công ty cho phần tóm tắt, không còn lỗi `managed-run-required`.
- `1.53.2`: phần tóm tắt giữ mức thinking của lượt chạy (run grant của Studio từ chối mức khác) và được viết 52k token; sửa lỗi `invalid_run_grant` khi tự compact ở 1.53.1.
- `1.53.1`: cuộc trò chuyện dài ở mức thinking xhigh được tóm tắt bình thường, không còn dừng vì hết token cap; phần tóm tắt nghĩ tối đa ở mức medium với ngân sách gấp đôi.
- `1.53.0`: Always bypass để commit, push, merge tới cuối plan rồi hỏi một lần; `/commit-ask off` cho commit không hỏi; câu hỏi trên Terminal công ty luôn hiện nút trả lời; team memory ghi đúng repository trong thư mục nhiều repo.
- `1.52.2`: xin nhiều helper general thì chạy một và báo agent chính merge ref rồi gọi tiếp, không còn bị từ chối rồi gọi lại mãi.
- `1.52.1`: (tag, chưa publish do capability lock ghi sai nguồn package) cùng nội dung 1.52.2.
- `1.52.0`: Harness công ty khai báo mọi helper; agent chính gọi bằng tên công việc explore, scout, advisor, general, review. Thêm advisor (ý kiến thứ hai) và general (làm trong clone riêng, trả về `refs/general/<id>`, chỉ macOS); bỏ helper verify. Cần Agent Studio schema 91 và Agent Watch mới.
- `1.51.2`: Khi member chọn chỉ chạy phần test liên quan, lệnh chạy một file, một bộ lọc hay một module được đọc đúng ở mọi công cụ test (Maven `-Dtest`/`-Dit.test` trước goal, Gradle, `node --import tsx --test`, Flutter, cargo…); lệnh chỉ biên dịch hay liệt kê test không còn bị tính là chạy test.
- `1.51.1`: Câu hỏi của harness công ty về test hay push không ai trả lời trong mười phút sẽ tự rút: chỉ chạy test liên quan, không push, task để qua đêm không còn đứng chờ tới sáng.
- `1.48.2`: Terminal nạp bản mới không cần đóng: `piagent reload`, và `piagent-update` tự yêu cầu, để mọi Terminal đang mở (`piagent`, `piagent studio`) nạp bản đã cài khi rảnh, giữ nguyên cuộc trò chuyện, task đang chạy xong trước; chỉ member được bỏ qua kiểm tra bắt buộc của team, trên thẻ duyệt, cho đúng code lúc đó.
- `1.51.0`: `piagent sessions` cho biết mọi session đang chạy, tạm dừng hay bị lỗi, gồm cả phiên công ty; Herdr lại thấy `piagent` và hiện trạng thái trên từng space sau `piagent sessions --setup-herdr`. Thêm quyền Always bypass: không sandbox, chỉ hỏi commit, push và xoá đường dẫn quan trọng.
- `1.50.0`: Harness công ty xét push theo từng repo: lần test nhỏ sau không xóa kết quả chạy toàn bộ, câu hỏi trước push ghi rõ đã chạy gì, review chạy trước push, thẻ duyệt hết hạn không còn bị báo là từ chối.
- `1.49.1`: Lượt chạy nói rõ đang chờ gì: reviewer đang chạy hiện trên dòng trạng thái, Activity liệt kê lời gọi của main agent và từng subagent, soạn được tin trong lúc chạy; câu trả lời trước review được đánh dấu bản nháp, câu cuối ghi kết quả cuối. Fast áp dụng theo từng model, cả cho subagent.
- `1.49.0`: Harness công ty không còn tự ép chạy toàn bộ test: thành viên chọn chạy phần liên quan, toàn bộ hay không chạy, được hỏi ở cuối thay đổi, trước khi chạy cả bộ test và trước khi push; Bypass tự chạy phần liên quan nhưng vẫn hỏi trước push.
- `1.48.5`: Task công ty chạy trong lúc `piagent-update` không còn bị mọi tool báo `managed-runtime-changed`, vì sandbox chạy bản sao riêng của đúng bản lúc bắt đầu; lượt không đọc được code không còn bị báo là đã đổi code.
- `1.48.4`: `/reload` trong `piagent studio` không còn làm hỏng cuộc trò chuyện; bản cập nhật yêu cầu trước `/reload` vẫn được nạp; Terminal chỉ nạp bản mới sau 10 giây rảnh liên tục và ô nhập trống, nên tin nhắn gõ ngay sau Esc không bị mất.
- `1.48.3`: Agent gửi thẳng hình và file vào chat bằng `![tên](đường/dẫn)`; SVG mở ra hình, có nút xem mã và tải về; ảnh đính kèm là thumbnail lớn, bấm xem được; review chạy được trong thư mục chứa nhiều repo.
- `1.48.1`: Dashboard trả lời nhanh hơn: cuộc trò chuyện mới dùng model và mức suy nghĩ đã chọn ở Terminal, tin nhắn đầu tiên luôn được gửi; Enter trong Terminal hiện tin nhắn ngay vì trạng thái repository được đọc ở nền và sự kiện phiên không còn ép ghi đĩa từng lần.
- `1.48.0`: Bypass dừng ở bước bàn giao: mọi chế độ hỏi trước khi push, tạo hoặc merge pull request, publish, deploy, chạy `ssh` hay tool cloud, upload, và trước công cụ MCP ghi ra ngoài; lệnh được kiểm tra thêm bằng cây cú pháp shell; thẻ duyệt có bốn lựa chọn (một lần, cả session, từ chối, từ chối và dừng lượt); `autoDeny` trong profile chặn lệnh ở mọi chế độ; dashboard stream mượt hơn.
- `1.47.0`: phiên công ty dùng các MCP server dev đã cài cho Piagent (cùng login; server do repo khai báo vẫn cần duyệt), thêm preset `atlassian` cho Jira và Confluence Cloud; tool `run_on_simulator` cho agent tự boot simulator iOS/Android, build, cài, mở app, chạy XCUITest, chụp màn hình và đọc log.
- `1.46.4`: agent xin nhiều subagent mà member không yêu cầu thì chạy một subagent thay vì bị chặn (một số model từng gọi lại liên tục đến khi member dừng); `piagent-update` đọc được `models.json` có comment như Pi, và lỗi cấu hình danh sách model không còn làm dừng cả bản cài.
- `1.46.3`: (tag, chưa publish do tiêu đề bản phát hành dài quá giới hạn của trang) cùng nội dung 1.46.4.
- `1.46.2`: tin nhắn gửi ngay sau một câu trả lời hiện ngay trong terminal (trước đây mất 1–2 giây vì panel PIAGENT quét working tree trước khi Pi nhận tin tiếp theo); WebUI hiện câu trả lời từng chữ trong khi model đang viết thay vì đợi hết đoạn, vẫn che bí mật viết qua nhiều từ.
- `1.46.1`: harness công ty có sổ phản biện (phản biện brief, finding review, claim fail; main ghi quyết định bằng `resolve_objection`), review một nhịp mỗi lượt, và 2–3 subagent cùng role chạy song song khi member yêu cầu (cần Agent Studio 0.50.0 và Agent Watch 0.15.17 / Windows 0.1.18 để mỗi subagent có grant riêng). Terminal công ty hiện checklist và việc từng subagent đang làm; gợi ý `@` hiện file và thư mục.
- `1.46.0`: Piagent chạy trong Pi home riêng `~/.piagent/agent`, mở bằng lệnh `piagent`; `pi` của member giữ nguyên bản gốc (không còn package Piagent, add-on, danh sách model hay panel footer). Lần cài đầu hỏi add-on và có dùng lại login của pi không; `piagent restore-pi --apply` dời bản cài cũ khỏi `~/.pi/agent`, có sao lưu. Cần Agent Watch 0.15.16 để thấy session cá nhân mới.
- `1.45.0`: file và ảnh trong prompt theo quyền đọc: `pi @file` giữ lại file được bảo vệ hoặc ngoài project; ảnh đính kèm qua `@path`, Ctrl+V, kéo thả, không còn đính kèm hai lần; prompt trong thư mục nhiều repo không còn làm terminal đứng hình.
- `1.44.4`: Herdr resume chế độ công ty: pane `piagent studio` báo trạng thái cho Herdr (cần 0.9.2+) và mở lại đúng conversation bằng `piagent studio --session`; guard WSL nhận đúng kho `agentwatch`; `--web` mở trình duyệt trong WSL.
- `1.44.3`: chống prompt injection hỏi hệ thống: `web_fetch` hỏi member trước trang lạ hoặc địa chỉ có `?`/`#`; câu trả lời helper và kết quả memory nằm trong rào "data, not instructions"; `run_on_host` ở Bypass vẫn hỏi khi đụng credential.
- `1.44.2`: harness công ty theo cỡ thay đổi (risk lanes, bật mặc định, tắt bằng `workflow.lanes: false`): sửa nhỏ (≤2 file, ≤40 dòng, không chạm file nhạy cảm) chỉ cần check, bỏ review; thay đổi rủi ro (migration, auth, CI, dependency, >12 file hoặc >400 dòng) bắt buộc check và review dù Harness chỉ đặt `suggest`. `workflow.main_web_lookups` (0–5) cho main agent tra web nhanh khi có research helper.
- `1.44.1`: cùng nội dung 1.44.0; chấp nhận tạm năm advisory undici mới (2026-10-27) tới 2026-11-07 vì Pi host ghim undici 8.10.2.
- `1.44.0`: (tag, chưa publish do advisory undici mới trong Pi host) `/style` chọn giao diện Terminal (bốn theme Piagent); `piagent skills add mattpocock/skills` thêm repo skill GitHub ghim theo commit; member dùng Pi mới hơn (vd 1.4.0) giữ nguyên `pi` của mình, Piagent chạy Pi 1.3.0 riêng trong `~/.piagent/pi-host` (`piagent pi`).
- `1.43.9`: đọc skill và lệnh trong plugin Claude/Codex (superpowers…); file agent gắn link mở ngay trong WebUI (code, ảnh, PDF/office); sửa hộp chọn thư mục trên Windows; harness không bắt check khi chỉ sửa tài liệu, không lặp câu trả lời; tìm JDK trên WSL2.
- `1.43.8`: (tag, chưa publish do test Linux mới đọc sai trường) cùng nội dung 1.43.9.
- `1.43.7`: (tag, chưa publish do kiểm tra wording công khai) cùng nội dung 1.43.9.
- `1.43.6`: xem thay đổi và Review khi agent đang chạy; trạng thái đang chạy không bị ẩn sau câu trả lời giữa chừng.
- `1.43.5`: preview ảnh đính kèm, đọc thêm .xlsx/.pptx/.odt/.ods/.odp/.rtf, ảnh cũ không làm request vượt 4 MiB, text trả lời tách đoạn.
- `1.43.4`: adaptive workflow Dev chọn và sửa race tải lịch sử WebUI khi cuộn lên; giữ nguyên kiểm chứng và approval.
- `1.43.3`: (tag, chưa publish do E2E lịch sử WebUI) adaptive workflow Dev lựa chọn; giữ safety, qua kiểm tra wording/native session và release notes.
- `1.43.2`: (tag, chưa publish do kiểm tra wording native session) adaptive workflow do Dev chọn, nhận diện BE/FE và kiểm chứng release notes đầy đủ.
- `1.43.1`: (tag, chưa publish do giới hạn độ dài release note) phát hành adaptive workflow; sửa wording tài liệu làm gate của 1.43.0 không qua.
- `1.43.0`: (tag, chưa publish) company harness tự nhận diện BE/FE theo repo/package; kế thừa skill/plan/requirement Dev chọn, lưu context tùy chọn qua lần mở lại, không ép phương pháp và không thay quyền hạn/approval.
- `1.42.1`: dashboard gửi JS/CSS gzip và tải Gateway/inspection riêng; lỗi tải Settings có thể đóng hoặc tải lại; hash file workspace nhỏ cấp phát buffer theo kích thước file, giữ kiểm tra nội dung và định danh file.
- `1.42.0`: dashboard thiết kế lại (một thang thiết kế, 13 theme tô tới mọi khung, header 52px, trang tạo mới có việc mẫu); tin cũ tự tải khi cuộn lên và giữ nguyên chỗ đang đọc, lịch sử hiện đúng định dạng ngay từ đầu, cửa sổ lịch sử 1.000 mục có nút về tin mới nhất; mỗi lượt đang chạy chỉ một hiệu ứng chạy; website và README viết lại; ghi chú phát hành có một nguồn `docs-site/releases.json` sinh ra `CHANGELOG.md`.
- `1.39.0`: cuộc trò chuyện công ty gửi Studio danh sách repository (`POST /studio/v1/managed/workspace`, chỉ khi Studio có `managed.workspace.v1`, Agent Studio 0.39.0); repo thuộc team khác hoặc ngoài danh sách repo của team hiện một dòng cho member (`agent-watch-project`, `managedProjectWarning`), không chặn; dashboard lưu ngôn ngữ và theme ở Gateway (`piagent-gateway/ui-preferences.json`) nên giữ sau khi khởi động lại.
- `1.41.0`: skill `fe-change-report` (chụp ảnh cũ/mới headless, khung đỏ đánh số, `report.html` không script); dashboard vẽ `reports/fe-change/<slug>/report.json` trong Tài liệu, ảnh qua `GET /api/v1/documents/<ref>/assets/<name>` (`document-asset-v1`), chỉ PNG trong `shots/` cạnh `report.json`.
- `1.40.0`: thư mục không có remote đọc được được báo cho Studio như project local (`local/git/<root commit>` hoặc `local/dir/<hash máy + đường dẫn>`, kèm tên thư mục, chỉ khi Studio có `managed.workspace.v2`, Agent Studio 0.40.0); mỗi run báo một lần; member thấy dòng cảnh báo cho mọi loại (`other_team`, `unlisted`, `unregistered`, `no_repository`; `managedProjectWarning` có thêm `name`).
- `1.38.2`: khung Tệp là cây thư mục như VS Code; theme màu (Piagent, Dracula, One Dark, Monokai, Nord, Tokyo Night, Catppuccin Mocha, Gruvbox, Solarized, GitHub) cho giao diện, editor và terminal, lưu trên trình duyệt (`piagent-webui-theme`); editor và terminal ghim dưới header khi hội thoại cuộn, có thanh chia độ rộng.
- `1.38.1`: nội dung như 1.38.0; 1.38.0 có tag nhưng không được publish vì hai test của bước kiểm tra phát hành (fixture Linux của terminal công ty, thời gian chờ thẻ duyệt).
- `1.38.0`: (tag, không publish) dashboard thành editor (file, tìm kiếm, lưu có kiểm tra xung đột, đổi tên/xóa, terminal cá nhân và công ty, review hunk Giữ/Hoàn tác, Timeline khôi phục lượt dùng chung checkpoint với `/undo`); quyền `bypass` cho cuộc trò chuyện cá nhân; cuộc trò chuyện công ty có `bypass` khi `harness.configuration.bypass_mode` là `true` (Agent Studio 0.38.0, Agent Watch 0.15.14 / Windows 0.1.17), "Toàn quyền" là `trusted-full-access`; `/bypass on|full|off`.
- `1.37.1`: đóng run lỗi rồi hỏi lại chỉ được ghi là đã đóng khi Agent Watch gửi lại thật (`close-retry`, Agent Watch 0.15.11 / Windows 0.1.16); với Agent Watch cũ run để mở và được khôi phục khi mở lại cuộc trò chuyện; đóng role của helper đi qua cùng cơ chế chờ Studio và không làm hỏng câu trả lời; settlement gửi lại khi lỗi tạm thời; bài học lệnh lỗi lặp theo cả câu lệnh; file feedback skill riêng cho từng tên; serve cũ bị bỏ khi đổi key; bảo mật: `web_fetch` và package proxy chặn địa chỉ nội bộ ở mọi dạng IPv6 (mapped/NAT64/6to4 dạng hex), package proxy kiểm tra và ghim địa chỉ cả khi có `HTTPS_PROXY`.
- `1.37.0`: câu trả lời Studio báo "Request interrupted" (upstream bị cắt giữa chừng) được hỏi lại như `upstream_interrupted` thay vì dừng task; thêm `piagent studio --rpc` cho script điều khiển một cuộc trò chuyện công ty; bộ soak task dài `evals/long-task-soak-v1` (chỉ trong repo).
- `1.36.1`: lỗi `managed-broker` (Agent Watch không tới được Studio) trong lúc Studio vẫn trả lời heartbeat được hỏi lại, chờ tăng dần từ 2 giây, tối đa 3 phút kể từ request thành công gần nhất, rồi mới báo lỗi; bước đóng run cuối lượt cũng vậy; mỗi lần chờ ghi vào `studio-link.jsonl` và báo về Studio (`broker_offline`).
- `1.36.0`: brief và kết quả `memory_search` gửi kèm `serve_id`; lượt dùng chúng gửi lại `serves` cùng retain (chỉ tới Studio nói protocol 4, Agent Studio 0.37.0) để Studio chấm ghi chú theo câu tiếp theo của member; lệnh lỗi giống nhau hai lần trong một lượt thành bài học; memory của repo bỏ task `not_durable`/`already_known`; skill hay làm hỏng lượt được đề xuất xem lại trong `.pi/piagent-state/skill-proposals`.
- `1.35.1`: lỗi của máy chủ model ngay giữa câu trả lời (OpenAI `server_error`/`api_error`, Anthropic `api_error`/`overloaded_error`) có mã `upstream_server_error` và được hỏi lại; vòng bị cắt vì lỗi tạm thời của nhà cung cấp tự chạy tiếp sau khi chờ (tối đa 8 lần, 15 giây tăng dần tới 5 phút, mỗi tin nhắn của member), báo agent lý do; mỗi lần hỏi lại ghi vào `studio-link.jsonl`.
- `1.35.0`: task công ty không dừng khi Studio cập nhật hoặc khởi động lại: Piagent đọc heartbeat của Studio (`/v1/heartbeat`, Studio 0.36.0) và hỏi lại khi Studio trả lời, không giới hạn thời gian chờ (Stop dừng được); lỗi key, quota, chính sách vẫn dừng ngay; mỗi lần chờ ghi vào `<agentDir>/logs/studio-link.jsonl` và báo về Studio (Logs → “Mất kết nối”); trang của Cloudflare/LAN edge thay cho câu trả lời của Studio có mã riêng `studio-gateway-unavailable`; một lượt trên dashboard chạy được tới 24 giờ (trước là 6).
- `1.34.3`: trạng thái cuộc trò chuyện công ty được ghi vào `~/.pi/agent/status/company`, nơi Agent Watch đọc (bản trước ghi vào thư mục riêng của phiên công ty nên Agent Watch không báo).
- `1.34.2`: helper gửi kết quả cho Studio bằng token hiện tại của nó (bản 1.34.1 dùng token đầu tiên, đã bị thay khi gia hạn, nên Studio không ghi nhận).
- `1.34.1`: hỏi Studio những gì nó hỗ trợ (capability); helper báo kết quả (xong, lỗi, đã dừng, chưa rõ); trạng thái từng cuộc trò chuyện cho Agent Watch báo khi cần bạn; comment theo dòng trên diff. (`1.34.0` được tag nhưng không phát hành.)
- `1.33.0`: chạy trên Pi 1.3.0 (từ 0.87.1); `pi` cá nhân cũng lên 1.3.0; Agent Watch tự ghi lại binding.
- `1.32.1`: Bypass được giữ sau khi tải lại; tab đang dùng không còn bị đăng xuất sau 8 giờ.
- `1.32.0`: lượt lỗi hoặc bấm Stop được dừng cả ở Studio (cần Agent Studio 0.32.0).
- `1.31.1`: `memory_ask` có ngay trong cuộc trò chuyện đầu tiên sau khi cập nhật.
- `1.31.0`: memory của team có luật của team, ưu tiên branch/thư mục đang làm, claim/verified, tool `memory_ask` (cần Agent Studio 0.30.0).
- `1.30.1`: Terminal công ty không còn hiện tên model (chỉ Main agent/Subagent); mở `piagent studio` ở thư mục home báo rõ cần vào thư mục dự án (trước đây báo nhầm “Agent Watch hoặc Piagent vừa cập nhật”).
- `1.30.0`: nén gzip phần thân yêu cầu lớn khi Studio hỗ trợ (cần Agent Studio 0.28.2 để có tác dụng); Terminal công ty có dòng tóm tắt lượt, Subagent và branch ở thanh dưới, thu gọn kết quả memory.
- `1.29.0`: Terminal công ty có phần đầu, thanh dưới và checklist plan riêng; chặn `/share`, `/bug`; các lệnh chọn model/đăng nhập báo Harness quyết định; dừng lượt giữa lệnh không còn làm hỏng các lượt sau (cần Agent Studio 0.28.1 và Agent Watch 0.15.7 / Windows 0.1.14).
- `1.28.3`: ngay sau khi Agent Watch tự cập nhật, `piagent studio` và dashboard chờ Watch ghi lại cấu hình thay vì báo lỗi.
- `1.28.2`: ngay sau khi cập nhật, `piagent studio` chờ Agent Watch ghi lại cấu hình (tối đa 90 giây) thay vì báo `managed-launch-binding-changed`.
- `1.28.1`: `piagent-update` tự dọn cấu hình Pi cá nhân gây xung đột (Piagent bị nạp hai lần, provider công ty cũ của Agent Watch), Pi cá nhân không mở cuộc trò chuyện công ty, Terminal công ty có `/help` tại chỗ và hướng dẫn mở lại bằng `piagent studio`. Member nào báo CLI "ăn cấu hình cũ" thì chạy `piagent-update`.
- `1.28.0`: team memory v2 (cần Agent Studio 0.28.0 để có mã lượt, outbox và số đo; trên 0.27.x vẫn ghi memory kiểu cũ): mỗi lượt vào memory đúng một lần, tóm tắt lại sau compaction, kèm tối đa ba lần check fail → pass quan sát được.
- `1.27.1`: team memory gửi được commit và tìm kiếm cả khi agent đang gọi model (trước đó token bị làm mới nên Studio trả 401); cần Agent Studio 0.27.1.
- `1.27.0`: team memory cho cuộc trò chuyện công ty (Agent Studio 0.27.0): mở đầu bằng bản tóm tắt từ memory của team về repo, mỗi lượt được lưu lại (đã lọc secret), agent và subagent tìm trong memory bằng `memory_search`; memory lỗi hay tắt không làm hỏng lượt.
- `1.26.1`: đổi tên cuộc trò chuyện được cả khi lượt đang chạy (trước đó menu báo `session-revision-stale` và giữ tên cũ); lỗi đổi tên, tạo nhánh, lưu trữ hiện bằng lời.
- `1.26.0`: lệnh `/` và phím tắt của Terminal trên dashboard (chạy ngay trên dashboard, không gửi cho model; ⌘⇧O, ⌘/, Esc); `/undo` hoàn tác file của lượt trước (từ chối khi file đã bị sửa tiếp); `start_process` giữ dev server qua nhiều lượt; lỗi TypeScript của file vừa sửa; `piagent studio --prompt … --json`; tin nhắn từ tab khác chờ lượt đang chạy; sẵn sàng cho Pi 1.2.0 (pin vẫn 0.87.1); test end-to-end của Harness chạy được trên CI.
- `1.25.0`: thiếu môi trường thì agent xin quyền và duyệt xong là chạy: `run_on_host` chạy đúng một lệnh trên máy member, ngoài sandbox (cài JDK/Node, git pull/push bằng tài khoản member, registry riêng; luôn hỏi, Bypass cũng hỏi; lệnh cần mật khẩu hay đăng nhập thì hỏi member qua `ask_user`), `start_docker` mở Docker rồi dùng `run_with_docker` ngay trong cuộc trò chuyện, mọi lỗi sandbox chỉ ra bước xin quyền thay vì “báo người dùng”; `fetch_origin` nhận `path` cho folder nhiều repo; lượt chỉ đọc bằng `git -C` không còn bị coi là sửa code.
- `1.24.0`: trang tạo cuộc trò chuyện mới có nút Fast cạnh model công ty khi Harness cho phép; bật trước khi gửi thì cuộc trò chuyện chạy Fast từ tin nhắn đầu (`session.create` mang `fast: true`, Harness không cho phép thì từ chối tạo); nút Fast ở đầu cuộc trò chuyện chuyển màu vàng khi bật.
- `1.23.1`: câu hỏi và yêu cầu duyệt của agent luôn nằm cuối cuộc trò chuyện, ngay trên ô nhập (trước đây nằm trên lượt đang chạy nên bị đẩy khỏi màn hình), trang tự cuộn tới khi có câu hỏi hoặc khi mở cuộc trò chuyện đang chờ; thẻ câu hỏi chữ lớn hơn, nút “Để agent tự quyết” ở giao diện sáng là nút viền.
- `1.23.0`: nút Fast (và `/fast on|off|status` trong Terminal) cho cuộc trò chuyện công ty khi Harness trong Studio cho phép: call của main agent trên model GPT (Codex) xin tier ưu tiên, Studio tính token gấp 2,5 lần vào quota, model Claude và vendor API key chạy tốc độ thường; tool lỗi trong phiên công ty được báo về Studio (Logs → “Tool lỗi”), secret được che, không gửi prompt; sửa lỗi cuộc trò chuyện công ty mới không gửi tin nhắn đầu sau khi Harness đổi mức suy luận. Cần Studio 0.26.0 và Agent Watch mang `fast_mode`.
- `1.22.1`: sửa lỗi dashboard trên Windows mở ra nhưng cứ “Đang mở Piagent…” khi project nằm trên ổ Windows nhìn từ WSL (`/mnt/d/…`): dashboard chờ phiên công ty tối đa 15 giây mỗi lượt đọc (thay đổi: 120 giây), chỉ coi là đã kết nối khi một lượt đọc được trả lời, quá hạn thì vẫn mở với cuộc trò chuyện cá nhân, báo “Phiên công ty đang chạy nhưng không trả lời” và hỏi lại sau một phút; trang cuộc trò chuyện cho Git 8 giây mỗi repository để liệt kê file thay đổi, quá hạn thì thử lại sau 5 phút; kiểm tra khi hoàn thành task vẫn chờ Git như cũ.
- `1.22.0`: đính kèm được mọi file code/văn bản (.html, .css, .js/.ts/.tsx, .py, .go, .java, .sql, .xml, .svg, .toml, mọi đuôi khác và file không đuôi như Dockerfile/Makefile), gửi dưới đúng tên file, host vẫn kiểm tra nội dung là văn bản; file nhị phân bị từ chối ngay kèm cách gửi khác (bảng tính → .csv, trình chiếu → .pdf, file nén/video/font → để trong project); tin nhắn có file đính kèm không còn hiện hai lần sau khi lượt xong.
- `1.21.1`: sửa lỗi bật Bypass khi lượt đang chạy (đang chờ duyệt lệnh) không có tác dụng và tải lại thì về “Hỏi trước”; cuộc trò chuyện công ty giờ đổi Hỏi trước/Bypass được giữa lượt, áp dụng cho các lệnh sau, lệnh đang chờ vẫn giữ thẻ duyệt; kết quả đổi quyền hiện thành thông báo.
- `1.21.0`: câu hỏi và yêu cầu duyệt của agent hiện từng thẻ một với thanh “Việc cần bạn quyết · 1/N” (ghi rõ main agent hay subagent nào, Hỏi hay Duyệt; main agent trước, rồi subagent theo thứ tự scout → research → verify → review, cùng agent thì hỏi trước hiện trước); thông báo góc phải khi cuộc trò chuyện khác xong lượt, lỗi, dừng hoặc chờ bạn trả lời/duyệt (bấm Mở để vào); cột trái sáng viền cam “Cần bạn trả lời”/“Cần duyệt”, “Xong · chưa xem” đến khi mở; tiêu đề tab đếm việc đang chờ; gateway đánh dấu cuộc trò chuyện có câu hỏi đang chờ; mỗi lần compact gửi cho Studio (`X-Agent-Compaction`, `X-Agent-Compacted`) để Logs hiện lý do, kích thước trước/sau và kết quả (cần Studio 0.25.0).
- `1.20.0`: sandbox công ty cài package không cần duyệt: lệnh bash thường đi qua proxy của Piagent (chạy ngoài sandbox) tới npm, PyPI, Go proxy, crates.io, Maven Central, Gradle, NuGet, RubyGems, Packagist, pub.dev, CocoaPods, Hex và tải về public từ GitHub; chỉ cổng 443/80, không IP trực tiếp hay mạng nội bộ; host khác bị chặn và lỗi ghi rõ host, vẫn phải dùng `run_with_network`; registry riêng thêm vào `~/.piagent/sandbox-domains`; Maven/Gradle (`./mvnw`, `./gradlew`) dùng được proxy; Bypass chạy `run_with_docker` không hỏi (trừ push/deploy/login/xoá không rõ đích); subagent chạy quá 15 phút (verify chạy cả bộ test) không còn bị dừng với `managed-helper-cancelled`; subagent review đọc được code đã commit ở các lượt trước (`since`, hoặc các commit của nhánh khi lượt chưa sửa gì) thay vì báo “không có patch”.
- `1.19.0`: task công ty có checklist được làm đến hết: khi main agent tự dừng giữa chừng lúc checklist còn bước (Harness bắt buộc plan), Harness tự cho làm tiếp bước kế tiếp (mỗi vòng là một run mới, dừng sau 2 vòng liên tiếp không tiến triển, tối đa 30 vòng); cuối mỗi lượt có dòng báo Hoàn thành / Dừng giữa chừng còn x/y bước / Lỗi / Bạn đã dừng, kèm nút Tiếp tục; bước member bảo để sau được ghi “để sau” chứ không ghi là xong; lượt có commit vẫn được check và review; run không đóng được (mất mạng, máy ngủ) kết thúc lượt là lỗi; sandbox công ty có `run_with_docker` (một lệnh được duyệt dùng internet và Docker engine, không có credential registry, Bypass vẫn hỏi khi mount ngoài project); `./gradlew` và `./mvnw` dùng lại distribution đã có trên máy; folder chứa nhiều repo hiện “N repo” và đổi nhánh từng repo; danh sách folder đầy tự nhường chỗ.
- `1.18.0`: đổi nhánh Git ngay trên dashboard (bấm vào tên nhánh: chọn nhánh có sẵn hoặc tạo nhánh mới; không đổi khi có cuộc trò chuyện đang chạy trong folder); lỗi tạm thời của model sau khi Studio đã nhận (stream bị cắt, model hoặc gateway không trả lời) tự thử lại tối đa 2 lần; Claude Haiku 5.5.
- `1.17.0`: dashboard hiện nhánh Git của project (dưới tên cuộc trò chuyện, ở thanh trạng thái và cạnh từng nhóm project); detached HEAD hiện mã commit màu cảnh báo.
- `1.16.3`: dashboard cập nhật bằng nút xong vẫn tự kiểm tra bản mới (trước đó bị tắt tới khi khởi động lại máy).
- `1.16.2`: Terminal (`pi`, `piagent studio`) hỏi "Cập nhật ngay / Để sau" khi có bản mới, `/piagent-update`; `/bypass` trong `piagent studio`; lệnh mạng hỏi kèm lý do; lỗi và ghi chú Harness trong Terminal bằng tiếng Việt. Đổi trình khởi chạy công ty: Agent Watch tự cập nhật cấu hình ở lần đồng bộ kế tiếp.
- `1.16.1`: có bản mới thì dashboard mở dialog "Cập nhật ngay / Để sau" (nhắc lại sau 1 giờ); dashboard và Terminal kiểm tra bản mới mỗi giờ; tab dashboard không còn mất đăng nhập vì server Piagent khác trên máy, tab hết phiên nói cách mở lại thay vì gọi lại liên tục với 401.
- `1.16.0`: Bypass cho cuộc trò chuyện công ty (chỉ hỏi việc bắt buộc: đẩy/gửi ra ngoài, migration, xóa không rõ đích, sudo); subagent mà Harness thêm giữa chừng dùng được ngay; phiên cá nhân "Toàn quyền" không hỏi `git add` toàn bộ.
- `1.15.2`: cuộc trò chuyện công ty dài tóm tắt được trở lại (trước đó Studio từ chối với 401 `authentication_required`); tóm tắt ở 90% cửa sổ model, muộn nhất 300k token; tóm tắt lỗi được thử lại sau 1, 2, 4 … phút.
- `1.15.1`: mỗi call model công ty báo Studio mục đích (Studio 0.20.0: Logs → "Lượt agent"); nhiều cuộc trò chuyện trong một folder không nhận nhầm thay đổi của nhau; runtime công ty không mở được nói rõ lý do và lưu trữ được.
- `1.15.0`: subagent bị Studio từ chối nói đúng lý do (cần Agent Watch 0.15.0); lệnh in nhiều và chạy lâu không còn bị dừng vì `managed-tool-output-too-large`; ghi vào `/tmp` được chỉ sang `$TMPDIR`.
- `1.14.0`: cập nhật Piagent giữ model mặc định và danh sách model thành viên đã chọn, chỉ thêm model mới của bản phát hành; trên Windows, WSL2 không còn bị báo là thử nghiệm.
- `1.13.1`: mở lại cuộc trò chuyện giữ đúng chỗ đang đọc (lần đầu mở ở tin mới nhất); chữ agent viết giữa các tool call hiển thị có định dạng thay vì markdown thô.
- `1.13.0`: Piagent trên Windows qua WSL2 (sandbox bubblewrap, Agent Watch cho Windows); sau khi cập nhật, mỗi thành viên nhập lại cấu hình Piagent trong Agent Watch.
- `1.12.1`: nhánh (fork) của cuộc trò chuyện công ty gửi được tin nhắn; nhánh tạo trước bản này cần tạo lại.
- `1.12.0`: @ trong dashboard chọn file và folder ở bất kỳ đâu trên máy, agent đọc được folder ngoài project (chỉ đọc); khung chat giữ tin nhắn đang soạn khi chuyển cuộc trò chuyện; skill và command của `.claude`, `.codex`, `.agents` (project và máy) dùng được bằng `/`; sandbox công ty chạy được unit và integration test của các ngôn ngữ phổ biến (cache package theo project, server trên localhost, Xcode đã chọn, .NET).
- `1.11.1`: cập nhật xong luôn chạy dashboard của bản mới: nút cập nhật trong dashboard khởi động lại dashboard đúng cách (bản 1.11.0 cài xong nhưng không tự khởi động lại), và `piagent dashboard` thay dashboard của bản cũ còn đang chạy sau `piagent-update`.
- `1.11.0`: dashboard tự kiểm tra bản mới (khi mở và mỗi 6 giờ; từ 1.16.1 mỗi giờ) và cập nhật Pi + Piagent bằng một nút, Pi luôn lên đúng bản Piagent yêu cầu, khoá khi đang có lượt chạy; thanh trạng thái kiểu IDE, bảng lệnh ⌘K/Ctrl+K, ⌘,/Ctrl+, mở Cài đặt; Cài đặt có ô tìm kiếm, nhóm mục và mục Phím tắt. Máy đang ở 1.10.0 cập nhật tay một lần; từ 1.11.0 bấm nút trong dashboard.
- `1.10.0`: main agent hỏi lại khi yêu cầu còn để ngỏ một quyết định (thẻ câu hỏi có lựa chọn đánh số, "Khác" và "Để agent tự quyết"); subagent được phản biện brief, bất đồng lần hai thì member quyết (báo cáo quy trình v3 cần Studio và Agent Watch mới, bản cũ vẫn nhận v2); subagent tự chạy lại trên model dự phòng khi hết quota; patch lớn được review theo từng phần; tab dashboard cũ không còn bị từ chối khi dashboard được mở lần nữa trong cùng trình duyệt.
- `1.9.3`: Enter khi gõ tiếng Việt (bộ gõ đang chốt chữ) không còn gửi tin hay tạo cuộc trò chuyện; bấm Enter hai lần chỉ tạo một cuộc trò chuyện và gửi một tin; subagent đọc tối đa 20.000 ký tự mỗi trang web (main giữ 100.000).
- `1.9.2`: ở chế độ công ty có subagent nghiên cứu, việc trên web do subagent này làm (main agent không còn công cụ web); kết quả search ghi rõ engine (Tavily, Exa, Parallel); agent tự giới thiệu là Piagent; dashboard không còn giật lên đầu khi gửi tin nhắn; bộ đếm subagent theo số Harness bật.
- `1.9.1`: subagent khảo sát và xác minh cho tài khoản công ty (chỉ khi Harness bật); tìm web qua search pool của Studio cho mọi vai; gửi `piagent/<version>` cho Studio. Sandbox công ty: đọc được `auth.json` nằm trong source (file dịch); giấu hẳn `.env*` (trừ file mẫu) để Vite/Vitest/Next vẫn chạy; ở thư mục không có git, lệnh chỉ đọc không còn bị tính là sửa code; E2E chạy qua `run_with_network`; bộ cài không gợi ý lệnh đã bỏ.
- `1.9.0`: phiên freeform — bỏ task contract và các command workflow (`/workflow`, `/fresh`, `/onboard`…); khung main/research/review cho tài khoản công ty; redact credential Studio; sửa duyệt trên WebUI.
- `1.8.0`: Pi 0.87.1, thêm GPT-6 Astra/Sol/Luna vào catalog, WebUI và tier routing opt-in. Không chạy lại 108 phiên hay claim hiệu suất GPT-6.
- `1.7.1`: Pi 0.86.1, chờ trong phiên đang mở, sửa context/usage và phục hồi; kết quả chạy lại 14 phiên lỗi được giữ riêng, không claim một full108 mới hay tiết kiệm token tổng thể.
- `1.7.0`: chỉ có annotated tag; macOS tag CI chạm giới hạn 40 phút hai lần nên npm và GitHub Release không được publish. Được thay bằng `1.7.1`.
- `0.1.x`: local/internal pilot.
- `0.2.x`: có guard ổn định và docs team.
- `1.0.2`: đủ security review, MCP registry, adapter schema versioned.
- `1.1.0`: đọc document ngoài project qua `additionalReadRoots`, MCP baseline bật mặc định ở cả hai lệnh install, pin Pi host `0.82.0`.
- `1.1.1`: `piagent-setup --no-mcp` thật sự không cài MCP (opt-out từng bị default mới của `1.1.0` đè); `site:check` không còn treo khi response vượt body cap và không còn `PASS` khi có địa chỉ chưa kiểm được; `piagent_document_read` từ chối byte không phải UTF-8/UTF-16 thay vì decode thành ký tự thay thế.
- `1.1.2`: đóng TOCTOU của document reader, hash evidence tính trên text đã redact, publish chờ đủ verify matrix.
- `1.1.3`: command mang secret không còn được dùng làm verify evidence, document reader từ chối FIFO thay vì treo, redact secret ngắn, redirect phải về đúng trang được kiểm.
- `1.1.4`: nhận diện secret dạng CLI option (`--token`, `--password`, `--api-key`) và Authorization header ở mọi vị trí argument.
- `1.1.5`: thêm `piagent-update` — một lệnh update cả Pi host, terminal helper và Pi package đúng thứ tự.
- `1.1.6`: `be-readonly-fe` giữ được backend read-only trong monorepo, detect FE/BE đọc cả workspace, và rule detect gộp về một chỗ.
- `1.1.7`: update global không còn chặn project đang chạy — lock chỉ block khi grant thật sự đổi, và profile dạng `extends` nhận policy từ platform đang cài thay vì giữ bản copy lúc onboard.
- `1.1.8`: Pi báo ngay ở đầu session khi có release mới, kèm lệnh chạy update.
- `1.1.9`: notice update hiện đúng trên bản cài bằng `pi install git:` — bản cài nhận diện theo vị trí thư mục, không theo `.git`.
- `1.2.0`: `piagent-mcp` quản lý server đầy đủ, server do repo mang theo phải được duyệt mới dùng được, và `/piagent-mcp` là command trong session chứ không phải nhờ model chạy bash.
- `1.2.1`: approval gate thật sự phủ direct tool và server đến qua `imports` — hai đường vòng mà bản `1.2.0` để hở; kèm một loạt fix về containment khi vendor, độ sâu shell guard, và credential trong URL.
- `1.2.2`: tool output dài được compact vào preview trong Pi và capture local cho Agent Watch/report; thêm `/setname` và `/logs` cho session naming và log audit gọn.
- `1.2.3`: gom command hằng ngày về `/workflow`, `/usage`, `/context`, `/permission`, `/onboard`, `/name` và `/fresh`.
- `1.2.4`: update global có fallback về user-writable npm prefix và project migration/doctor là bước hậu kiểm tùy chọn.
- `1.2.5`: updater đọc đúng metadata singleton-array của npm 12.
- `1.2.6`: Context Engine v2, dynamic tool loading, hard-budget retrieval, semantic compaction, Agent Watch telemetry/feedback và quality benchmark theo context efficiency.
- `1.2.7`: refresh exact MCP/subagent add-on pins, loại dependency URL/static-server có advisory và chặn cả moderate advisory trong runtime release gate.
- `1.2.8`: cài `pi-web-access@0.17.0` mặc định trong setup/update để researcher subagents có web/search/fetch thật; thêm `--no-web-access` cho máy không được phép browse.
- `1.2.9`: hợp nhất Context Engine exclusion policy giữa CLI và runtime, resolve profile `extends`, loại `readOnlyPaths`, tự rebuild index khi policy digest đổi, chặn symlink source ra ngoài project, và làm rõ lỗi thiếu migrator trong update dry-run.
- `1.2.10`: bắt buộc `contextIndexV2Status` nhận explicit exclusion policy; Context Engine storage chuyển sang owner-only, bật core + FTS5 secure-delete và tự retry FTS rebuild/VACUUM khi policy đổi để purge raw bytes của index cũ.
- `1.2.11`: Task Contract v2 gắn session/attempt, retry có giới hạn, work-plan
  progress, Git baseline-aware changed files, scope + all-command final gate,
  hard completion hook, context pack dedupe, fail-closed verifier và bounded
  symlink-safe local state dùng được giữa nhiều Pi session/subagent.
- `1.2.12`: benchmark release `production-v1` 108 session, Wilson quality
  interval, so sánh có kiểm soát với surface baseline `codex-cli` trong
  `CODEX_HOME` riêng, và retry chỉ dành cho lỗi hạ tầng.
- `1.2.13`: trang benchmark tĩnh với evidence `production-v1` đã verify, chart
  score/token/paired-win, và snapshot đã sanitize trong quality benchmark guide.
- `1.2.14`: tách runtime theo layer có enforce bằng máy (dependency direction +
  file budget), integrity lock pin mọi module vừa tách, maintainer doc EN/VI, và
  bỏ `/name` custom để không shadow lệnh gốc của Pi.
- `1.2.15`: update stable chạy được trên máy đang đăng ký Piagent bằng đường dẫn
  local, kèm regression chặn installer đọc nhầm version Pi hiển thị.
- `1.2.16`: default Codex chuyển sang `openai-codex/gpt-5.5:high`, fallback khi
  thiếu thinking suffix là `high`.
- `1.2.17`: doc site song ngữ đầy đủ — 17 trang có bản EN, chuyển VI/EN cùng chủ
  đề, và gate kiểm link + locale parity.
- `1.3.0`: bản stable đầu tiên của Intelligence Engine — Criterion Graph, bounded
  current-source context, tool surface ổn định, trần một continuation, verify
  trên cây hiện tại, resume/handoff bền. Pin Pi host `0.84.1`, install stable
  dùng npm `latest` + tag `v1.3.0`.
- `1.3.1`: mở rộng integrity inventory sang TypeScript loader/CLI dispatcher và
  các module task-state/verification còn lại; thay full-file hashing mỗi tool
  call bằng metadata cache fail-closed; bỏ shell interpolation trong probe
  `pdftotext`; JSONL state lock publish owner nguyên tử và tự phục hồi khi
  writer bị kill.
- `1.4.0`: Local Session Hub — Gateway một-instance-mỗi-profile và
  `piagent dashboard` để tạo/mở lại/resume/rename/pin/archive/fork session mà
  không tốn thêm model turn; client MUI conversation-first song ngữ với Agent
  Inspector; projection Task Changes / Working Tree / Staged có bounded diff,
  provenance và enforce protected path; session lease bền, recovery khi restart
  hoặc owner cũ treo, doctor có repair tường minh.
- `1.6.1`: patch ổn định runtime và chi phí — transcript chỉ hiện response khi
  durable task đã terminal, Activity phân loại đúng retry/helper failure, review
  repo ngoài chỉ nhận read grant session-scoped cho checkout chính xác, và direct
  subagent bị khóa solo-first với một helper read-only có budget hữu hạn. Benchmark
  thêm gate provider-free/Codex-relative nhưng không đưa ra claim chi phí mới.
- `1.6.0`: context evidence khóa đúng turn/session/task run; WebUI có canonical
  live state, watchdog và Stop an toàn qua reload/multi-tab; chat chỉ hiện kết
  quả thành công còn retry/lỗi nằm trong Activity; deep-logic benchmark có bài
  temporal billing nhiều package và accounting fail-closed. Release này không
  đưa ra claim token mới vì production benchmark đã được operator dừng.
- `1.5.5`: hotfix WebUI command execution — approval nhận đúng opaque tool-call
  ID, lệnh tìm kiếm không còn bị nhận nhầm thành migration, Stop hủy approval
  đang chờ, activity chỉ báo running sau khi command thật sự chạy, và restart
  không tái sử dụng process treo.
- `1.5.4`: hotfix WebUI giữ ownership qua workflow dispatch bất đồng bộ, không
  còn báo `session-command-effect-unknown` giả; session đã tạo được tự đồng bộ
  mà không gửi lại, và transcript không lặp tin workflow sau khi persisted.
- `1.5.3`: WebUI có workflow theo từng tin nhắn thay vì khóa cả session, mặc
  định hiển thị rõ GPT-5.6 Sol High, Project Controls typed và UI gọn sau nút
  `+`; benchmark thêm `deep-logic-v1`, WebUI parity provider-free và hai family
  capability cho session control/timeline recovery.
- `1.5.2`: kéo thả và dán tài liệu vào ô chat mới. Nút kẹp giấy vốn đã đưa file
  vào session mới; kéo thả là lối vào duy nhất còn im lặng, file thả xuống bị
  mất mà không báo gì.
- `1.5.1`: bản phát hành mang nội dung của `1.5.0` tới registry. `1.5.0` được
  tag nhưng release matrix fail trên macOS nên job publish không chạy; tag cũ
  được giữ nguyên thay vì dời, vì bootstrap dựa trên tính bất biến của tag.
- `1.5.0`: document workspace, bounded file attachments, deterministic session
  titles và compact live activity timeline trong Session Hub. Không có trên
  registry — dùng `1.5.1`.
- `1.4.1`: maintenance release cho Session Hub và guard — session tiếp tục được
  qua nhiều Task Contract thay vì bị terminal giữa cuộc trò chuyện, task chỉ
  chạy test/build được cấp đúng execution authority, Gateway/local install luôn
  đồng bộ cùng checkout, context usage của session đã lưu hiển thị trong WebUI,
  và integrity/redaction/docs parity được mở rộng tới shell, browser bundle,
  TypeScript graph, npm token cùng các lệnh remedy có thể thực thi.

## Không publish

- `auth.json`
- `.env`
- session files
- private token
- project data dump

## Team onboarding

1. Install exact Pi host version declared by the target release.
2. Install the pinned terminal helper and matching Pi package.
3. Login OAuth provider.
4. Run `pi` in the target project.
5. Ask the agent to inspect the project read-only and record its project context.
6. Choose/apply a profile inside Pi.

Chi tiết: `docs/team-onboarding.md` và `docs/distribution-standard.md`.
