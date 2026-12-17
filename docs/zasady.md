# Zasady

Twoja lista. Zbierana z prawdziwych decyzji w tym projekcie — każda zasada ma pod sobą
sytuację, z której wyrosła, żeby nie została pustym hasłem.

Zaczęta 2026-09-16.

---

## O budowaniu

**Najprostsza rzecz, która zadziała, wygrywa z elegancką, która zadziała pod warunkiem.**

Po zalogowaniu w banku przeglądarka wraca na adres z kodem autoryzacyjnym. Elegancko byłoby
postawić lokalny serwer, który ten kod łapie automatycznie. Prościej: wklejasz adres ręcznie.
Serwer wymagałby, żeby Enable Banking zaakceptowało adres `localhost` na białej liście — czego
nie wiedzieliśmy. Wklejanie działa zawsze.

**Spike to eksperyment, który odpowiada na jedno pytanie i potem ląduje w koszu.**

W momencie, w którym zaczynasz dbać o jakość jego kodu, przestał być spike'em i stał się
pierwszą wersją aplikacji — czyli fundamentem, którego nikt świadomie nie wybrał.

**Praca, która ulepsza kod, ale nie posuwa budowy, ma zostać nazwana po imieniu, zanim się
ją zrobi.**

Refaktory, lepsze abstrakcje, jeszcze jedna biblioteka do sprawdzenia — każde z tego wygląda
jak postęp i nie jest nim. To nie znaczy, że nigdy tego nie robimy. Znaczy, że mówimy głośno,
czym to jest.

---

## O danych i integracjach

**Pole obecne to nie to samo co pole wypełnione.**

`merchant_category_code` występuje w 100% transakcji z Lazurze i jest puste w 100% z nich.
Gdybyśmy sprawdzali obecność kluczy, a nie ich wypełnienie, zbudowalibyśmy kategoryzację na
polu, którego nigdy nie ma.

**Raport diagnostyczny opisuje to, co zastał, a nie odhacza listy tego, czego się spodziewał.**

Pierwsza wersja raportu sprawdzała wymyśloną listę nazw pól. Na kompletnych danych pokazała
0% w każdej linii, bo bank nazywał pola inaczej. Lista oczekiwań pokazuje zera także wtedy,
gdy to Ty się myliłeś — i wygląda wtedy identycznie jak prawdziwy brak danych.

**Dwie integracje tego samego standardu pokazują, co standard gwarantuje. Jedna pokazuje, co
robi jeden dostawca — i pomylisz to ze standardem.**

Lazur i Orbita mają wspólnych sześć wypełnionych pól. Wszystko poza nimi różni się w obie
strony: co u jednego jest w 100% transakcji, u drugiego nie ma go wcale. Gdybyśmy zatrzymali
się na Lazurze, zaprojektowalibyśmy model danych pod Lazur i uznali go za model bankowy.

**Deklarowane maksimum to nie obietnica.**

Orbita ogłasza w swoim API zgodę na 180 dni i odrzuca żądanie na 180 dni. Przy 90 działa.
Deklaracja jest informacją, nie zobowiązaniem — sprawdza się ją wywołaniem.

---

## O niezawodności

**Automat, który potrafi paść po cichu, jest gorszy niż brak automatu.**

Bez automatu wiesz, że musisz sprawdzić. Z automatem jesteś przekonany, że nie musisz.
Nieodświeżone dane finansowe wyglądają dokładnie tak samo jak spokojny miesiąc — i odczytasz
zaniżoną kwotę z pełnym zaufaniem.

**Sprawdzenie, czy coś żyje, nie może mieszkać wewnątrz tego, co sprawdza.**

Harmonogram w Supabase przestaje działać, gdy Supabase uśpi projekt. Czyli mechanizm, który
miał temu zapobiec, ginie razem z tym, czego pilnował. Kontrola musi być na zewnątrz.

**Naprawiony błąd bez testu wraca.**

Test jest tańszy niż drugie szukanie tej samej przyczyny. Trzy błędy naprawione dziś dostały
test, który wywala się na starym zachowaniu — bo test, który przechodzi w obie strony, nie
sprawdza niczego.

---

## O bezpieczeństwie

**Rozdzielaj dane od dostępu.**

Wyciek kopii danych jest przykry i skończony. Wyciek poświadczeń jest ciągły i rośnie w czasie.

Przypis do tej zasady, ważniejszy niż ona sama: **dziś ta zasada przegrała.** Trzymanie klucza
do banku na laptopie wymagałoby, żeby laptop był włączony — czyli kosztem tego, po co w ogóle
idziemy w chmurę. Zasada to argument w dyskusji, nie wyrok. Przegrywa z silniejszym wymaganiem
i to jest normalne. Nienormalne jest przegrywanie po cichu, bez odnotowania.

**Sekret raz wrzucony do repozytorium zostaje w historii, nawet po skasowaniu pliku.**

Dlatego `.gitignore` powstaje przed pierwszym commitem, a nie po pierwszym wpadnięciu.

---

## O sprawdzaniu

**Zanim zaprojektujesz mechanizm, zmierz, czy on w ogóle pomaga.**

Silnik reguł — warunki, priorytety, ostrzeżenia o konfliktach — miał być największym kawałkiem
pierwszej wersji. Pomiar na Twoich własnych danych pokazał, że **każdy dodatkowy warunek pogarszał
wynik**: sam sprzedawca 60,7%, z typem operacji 59,7%, z przedziałem kwoty 56,4%. Węższy klucz lepiej
opisuje przeszłość i rzadziej trafia w przyszłość. Bez tego pomiaru zbudowalibyśmy najbardziej
skomplikowaną część aplikacji po nic — i uznali to za postęp.

**Pomiar, którego nie zapisałeś, nie istnieje.**

W specyfikacji powołałem się na liczbę, która żyła tylko w naszej rozmowie. Recenzent nie znalazł jej
w żadnym pliku i słusznie napisał, że jest nieodtwarzalna — a że w logu stała inna liczba o podobnym
kształcie, wyglądało to, jakby spec przeczył dokumentacji. Liczba, która uzasadnia decyzję, ląduje w
logu w momencie, w którym powstaje, razem z metodą. Nie wtedy, kiedy ktoś o nią zapyta.

**Poprawka to nowe twierdzenie, nie naprawa.**

Pierwszy pomiar dał zero ręcznych nadpisań miesiąca księgowego. Drugi dał pięć. Ogłosiłem, że pierwszy
był błędny, i zbudowałem na tym decyzję projektową. Tych pięć to były **wiersze nagłówka** — filtr
wpuścił je jako dane. Pierwszy pomiar był poprawny od początku. Kiedy drugi pomiar przeczy pierwszemu,
żaden z nich nie wygrywa: wygrywa trzeci, zrobiony inaczej niż oba.

**Własnej prozy nie da się czytać krytycznie.**

Dwie niezależne recenzje na świeżym kontekście znalazły w tym samym dokumencie siedem błędów
krytycznych — cztery, a potem, już po moich poprawkach, trzy kolejne. **Żaden nie dotyczył liczby.**
Wszystkie dziewięć liczb, które recenzent przeliczył od zera, wyszły zgodnie. Błędy były wyłącznie w
tekście zbudowanym wokół nich: kolumna, na której stały trzy kryteria i której nie było w modelu;
liczby w warunku odbioru, które nie sumowały się do całości; endpoint opisany dokładnie na odwrót.
Autor czytając siebie dopowiada z pamięci to, czego na stronie nie ma — czyli dokładnie to, czego nie
będzie miał ten, kto to zaimplementuje.

---

## O decyzjach

**Drzwi w jedną stronę i w dwie strony.**

Odwracalne decyzje — biblioteka, struktura katalogów, nazewnictwo — podejmuje się szybko i
samemu. Nieodwracalne — baza danych, format przechowywania, wystawienie czegoś do internetu,
cokolwiek dotykającego pieniędzy — wymagają Twojej zgody i policzonego kosztu alternatyw.

Najczęstsza pomyłka to pomylenie kierunku: paraliż przy decyzjach odwracalnych i beztroska
przy nieodwracalnych.

**Decyzja, której powodu nie zapisano, zostanie odwrócona za pół roku przez kogoś, kto nie
wiedział, co ją uzasadniało.**

I tym kimś zwykle jesteś Ty sam. Stąd `docs/decisions.md` — nie po to, żeby ładnie wyglądało,
tylko żeby argument przeżył dłużej niż pamięć o nim.

---

## Drobiazg, który kosztuje czas co tydzień

**W terminalu `?`, `&`, `*` i spacja to składnia powłoki, nie znaki.**

Niezacytowany adres URL z `&` zsh potraktuje jako „uruchom w tle", a `?` jako wzorzec nazwy
pliku. Adresy i ścieżki zawsze w apostrofach — albo wczytywane przez `read -r "ZMIENNA?tekst"`,
co jest odporne na wszystko, bo powłoka nigdy tego tekstu nie ogląda.
